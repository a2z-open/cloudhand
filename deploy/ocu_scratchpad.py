"""Use Open Computer Use to edit only CloudHand-owned plain-text GTK windows."""

import importlib.util
import hashlib
import json
import os
import re
import select
import signal
import subprocess
import sys
import tempfile
import time
import uuid

from open_computer_use import BUS, ENGINE

APP = "cloudhand-ocu-scratchpad"
EDITOR = "CloudHand Scratchpad Text"
MAX_DOCUMENT_BYTES = 8000
MAX_OPEN_DOCUMENTS = 4
documents = {}
REPLY = b"CLOUDHAND_REPLY "


def available():
    return all(os.access(path, os.X_OK) for path in (ENGINE, BUS)) and importlib.util.find_spec("gi") is not None


def read_json(stream, prefix=b""):
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        if not select.select([stream], [], [], max(0, deadline - time.monotonic()))[0]:
            break
        line = stream.readline(100_001)
        if not line.endswith(b"\n") or len(line) > 100_000:
            raise RuntimeError("Scratchpad response unavailable")
        if line.startswith(prefix):
            return json.loads(line[len(prefix):])
    raise RuntimeError("Scratchpad response timed out")


def private_environment(directory):
    return {
        "PATH": "/usr/bin:/bin", "HOME": directory, "TMPDIR": directory,
        "XDG_RUNTIME_DIR": directory, "XDG_CONFIG_HOME": directory,
        "DISPLAY": os.environ["DISPLAY"], "XAUTHORITY": os.environ["XAUTHORITY"],
        "LC_ALL": "C.UTF-8", "GTK_A11Y": "always", "GSETTINGS_BACKEND": "memory",
    }


class Document:
    def __init__(self, identity):
        self.app = f"{APP}-{identity}"
        self.directory = tempfile.TemporaryDirectory(prefix="cloudhand-scratchpad-")
        self.env = private_environment(self.directory.name)
        try:
            self.worker = subprocess.Popen(
                [BUS, "--", "/usr/bin/python3", __file__, "--editor", identity],
                env=self.env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL, start_new_session=True, bufsize=0,
            )
            ready = read_json(self.worker.stdout, REPLY)
            self.pid = ready["pid"]
            self.title = ready["title"]
            self.env["DBUS_SESSION_BUS_ADDRESS"] = ready["bus"]
            self.env["AT_SPI_BUS_ADDRESS"] = ready["a11yBus"]
        except BaseException:
            self.close()
            raise

    def close(self):
        process = getattr(self, "worker", None)
        if process is not None:
            if process.poll() is None:
                try:
                    os.killpg(process.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
            try:
                process.wait(timeout=0.5)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()
            process.stdin.close()
            process.stdout.close()
        self.directory.cleanup()

    def editor_request(self, request):
        self.worker.stdin.write(request + b"\n")
        self.worker.stdin.flush()
        result = read_json(self.worker.stdout, REPLY)
        if result.get("error"):
            raise ValueError("The scratchpad contains too much text")
        return result["text"]

    def write(self, value):
        with subprocess.Popen(
            [ENGINE, "mcp"], env=self.env, stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        ) as engine:
            def call(request_id, name, arguments):
                request = {
                    "jsonrpc": "2.0", "id": request_id, "method": "tools/call",
                    "params": {"name": name, "arguments": {"app": self.app, **arguments}},
                }
                engine.stdin.write(json.dumps(request).encode() + b"\n")
                engine.stdin.flush()
                response = read_json(engine.stdout)
                result = response.get("result", {})
                if response.get("id") != request_id or not result or result.get("isError"):
                    raise RuntimeError("Open Computer Use could not verify the scratchpad action")
                return result

            try:
                state = call(1, "get_app_state", {
                    "include_screenshot": False, "text_limit": 40, "max_tree_nodes": 30,
                })["content"][0]["text"]
                expected = f'App={self.app} (pid {self.pid})\nWindow: "{self.title}", App: {self.app}.\n'
                matches = re.findall(rf"^\s*(\d+) text {EDITOR} (?:Value: .*? )?Frame:", state, re.MULTILINE)
                if not state.startswith(expected) or len(matches) != 1:
                    raise RuntimeError("Scratchpad editor identity could not be verified")
                call(2, "set_value", {"element_index": matches[0], "value": value})
            finally:
                # Close only the fixed engine process for this one request.
                if engine.poll() is None:
                    engine.kill()

        actual = self.editor_request(b"read")
        if actual != value:
            raise RuntimeError("Scratchpad readback did not match")
        return actual


def perform(action):
    operation = action.get("operation")
    fields = {"kind", "operation", "text"}
    if operation != "create":
        fields.update(("scratchpadId", "previousTextHash"))
    if set(action) != fields or operation not in ("create", "replace", "append"):
        raise ValueError("Invalid scratchpad action")
    text = action["text"]
    if not isinstance(text, str) or "\0" in text or len(text.encode()) > MAX_DOCUMENT_BYTES:
        raise ValueError("Invalid scratchpad text")

    for identity, document in list(documents.items()):
        if document.worker.poll() is not None:
            document.close()
            del documents[identity]

    if operation == "create":
        if len(documents) >= MAX_OPEN_DOCUMENTS:
            raise ValueError("Close a scratchpad before creating another")
        identity = uuid.uuid4().hex
        document = Document(identity)
        try:
            document.editor_request(b"lock")
            verified = document.write(text)
            document.editor_request(b"unlock")
        except BaseException:
            document.close()
            raise
        documents[identity] = document
    else:
        identity = action["scratchpadId"]
        if not isinstance(identity, str) or identity not in documents:
            raise ValueError("Scratchpad is no longer open")
        digest = action["previousTextHash"]
        if not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest):
            raise ValueError("Invalid scratchpad text fingerprint")
        document = documents[identity]
        try:
            previous = document.editor_request(b"lock")
            if hashlib.sha256(previous.encode()).hexdigest() != digest:
                return {"ok": False, "error": "scratchpad-changed"}
            if operation == "append":
                text = previous + text
            if len(text.encode()) > MAX_DOCUMENT_BYTES:
                raise ValueError("Scratchpad text is too large")
            verified = document.write(text)
        finally:
            document.editor_request(b"unlock")
    return {"ok": True, "scratchpadId": identity, "text": verified, "engine": "open-computer-use"}


def editor(identity):
    import gi
    from gi.repository import Gio

    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    address, = bus.call_sync(
        "org.a11y.Bus", "/org/a11y/bus", "org.a11y.Bus", "GetAddress",
        None, None, Gio.DBusCallFlags.NONE, 2000, None,
    ).unpack()
    os.environ["AT_SPI_BUS_ADDRESS"] = address
    gi.require_version("Gtk", "3.0")
    from gi.repository import GLib, Gtk

    GLib.set_prgname(f"{APP}-{identity}")
    title = f"CloudHand Scratchpad · {identity[:8]}"
    window = Gtk.Window(title=title)
    window.connect("destroy", Gtk.main_quit)
    window.set_default_size(640, 420)
    scroll = Gtk.ScrolledWindow()
    view = Gtk.TextView()
    view.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
    view.set_monospace(True)
    view.set_left_margin(14)
    view.set_top_margin(12)
    view.get_accessible().set_name(EDITOR)
    buffer = view.get_buffer()
    scroll.add(view)
    window.add(scroll)
    window.show_all()

    def reply(value):
        print(REPLY.decode() + json.dumps(value), flush=True)

    def answer():
        text = buffer.get_text(buffer.get_start_iter(), buffer.get_end_iter(), True)
        value = {"text": text} if len(text.encode()) <= MAX_DOCUMENT_BYTES else {"error": "limit"}
        reply(value)

    def request(source, condition):
        instruction = sys.stdin.buffer.readline(16)
        if condition & (GLib.IO_HUP | GLib.IO_ERR) or instruction not in (b"read\n", b"lock\n", b"unlock\n"):
            Gtk.main_quit()
            return False
        if instruction == b"lock\n":
            view.set_sensitive(False)
        elif instruction == b"unlock\n":
            view.set_sensitive(True)
            reply({"text": ""})
            return True
        answer()
        return True

    GLib.io_add_watch(sys.stdin.fileno(), GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, request)
    reply({"pid": os.getpid(), "title": title, "bus": os.environ["DBUS_SESSION_BUS_ADDRESS"], "a11yBus": address})
    Gtk.main()


if __name__ == "__main__" and len(sys.argv) == 3 and sys.argv[1] == "--editor":
    editor(sys.argv[2])
