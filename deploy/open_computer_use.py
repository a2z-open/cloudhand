"""Run the pinned OCU engine against a task-local calculator on the hosted desktop."""

import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import time

ENGINE = "/opt/cloudhand-desktop/open-computer-use-1.1.5"
CALCULATOR = "/usr/bin/galculator"
BUS = "/usr/bin/dbus-run-session"
RESULT = re.compile(r"^\s*\d+ text\s+Value: ([^\r\n]+?) Frame:", re.MULTILINE)
NUMBER = re.compile(r"[+−-]?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?")


def available():
    return all(os.access(path, os.X_OK) for path in (ENGINE, CALCULATOR, BUS))


def run_in_session(path, arguments):
    with tempfile.TemporaryDirectory(prefix="cloudhand-ocu-") as directory:
        env = {
            "PATH": "/usr/bin:/bin",
            "HOME": directory,
            "XDG_RUNTIME_DIR": directory,
            "XDG_CONFIG_HOME": directory,
            "TMPDIR": directory,
            "DISPLAY": os.environ["DISPLAY"],
            "XAUTHORITY": os.environ["XAUTHORITY"],
            "LC_ALL": "C.UTF-8",
            "GTK_A11Y": "always",
            "GSETTINGS_BACKEND": "memory",
        }
        with subprocess.Popen(
            [BUS, "--", "/usr/bin/python3", path, *arguments],
            env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, text=True, start_new_session=True,
        ) as process:
            try:
                output, _ = process.communicate(timeout=15)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.communicate()
                raise
        if process.returncode:
            raise RuntimeError("Open Computer Use could not verify the action")
        # The AT-SPI registry daemon writes a startup banner to the session's stdout.
        return json.loads(output.splitlines()[-1] if output else "")


def calculate(action):
    if set(action) != {"kind", "left", "operator", "right"}:
        raise ValueError("Invalid calculator request")
    left, operator, right = action["left"], action["operator"], action["right"]
    if (any(type(value) is not int or not 0 <= value <= 9999 for value in (left, right))
            or operator not in ("+", "-", "*", "/") or (operator == "/" and right == 0)):
        raise ValueError("Invalid calculator expression")
    if not available():
        raise RuntimeError("Open Computer Use is unavailable")
    return run_in_session(__file__, [f"{left}{operator}{right}="])


def call(engine, request_id, name, **arguments):
    request = {
        "jsonrpc": "2.0", "id": request_id, "method": "tools/call",
        "params": {"name": name, "arguments": {"app": "galculator", **arguments}},
    }
    engine.stdin.write(json.dumps(request) + "\n")
    engine.stdin.flush()
    response = json.loads(engine.stdout.readline(100_001))
    if response.get("id") != request_id or not response.get("result"):
        raise RuntimeError("Open Computer Use returned no matching response")
    result = response["result"]
    if result["isError"] or result["content"][0]["type"] != "text":
        return None
    return result["content"][0]["text"]


def read_result(text):
    values = RESULT.findall(text)
    if len(values) != 1 or not NUMBER.fullmatch(values[0]):
        raise RuntimeError("Calculator did not show a verified numeric display")
    return values[0].replace("−", "-")


def observed_button(text, key):
    indices = re.findall(
        rf"^\s*(\d+) toggle button {re.escape(key)} Secondary Actions: click Frame:",
        text, re.MULTILINE,
    )
    if len(indices) != 1:
        raise RuntimeError("Calculator button could not be verified")
    return int(indices[0])


def calculator_session(keys):
    with (
        subprocess.Popen([CALCULATOR], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL) as calculator,
        subprocess.Popen(
            [ENGINE, "mcp"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
        ) as engine,
    ):
        try:
            identity = f"App=galculator (pid {calculator.pid})\n"
            request_id = 0
            while request_id < 4:
                request_id += 1
                text = call(engine, request_id, "get_app_state", include_screenshot=False)
                if text and text.startswith(identity) and read_result(text) == "0":
                    break
                time.sleep(0.2)
            else:
                raise RuntimeError("Calculator did not open at its default value")
            for key in keys:
                request_id += 1
                index = observed_button(text, key)
                text = call(engine, request_id, "click",
                            element_index=index, click_method="accessibility")
                if not text or not text.startswith(identity):
                    raise RuntimeError("Open Computer Use could not verify a button press")
            result = read_result(text)
            # Give the live desktop viewer enough time to see the Calculator result.
            time.sleep(1.5)
            return {"ok": True, "result": result, "engine": "open-computer-use"}
        finally:
            engine.kill()
            calculator.terminate()
            try:
                calculator.wait(timeout=1)
            except subprocess.TimeoutExpired:
                calculator.kill()


if __name__ == "__main__":
    print(json.dumps(calculator_session(sys.argv[1])))
