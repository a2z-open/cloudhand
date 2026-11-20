"""Verify a private CloudHand terminal using uv run --with websocket-client."""
import base64
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.request
from uuid import uuid4

from websocket import WebSocketBadStatusException, create_connection

target = sys.argv[1] if len(sys.argv) > 1 else "4318"
if target not in ("4318", "4328", "--public"):
    raise SystemExit("Use a local terminal port (4318 or 4328) or --public.")
public = target == "--public"
if public and sys.argv[2:] != ["--stdin"]:
    raise SystemExit("Read the cloud terminal login from stdin.")
login = sys.stdin.read().strip() if len(sys.argv) == 3 and sys.argv[2] == "--stdin" else (
    Path.home() / ".config/cloudhand/terminal-login"
).read_text().strip()
authorization = "Basic " + base64.b64encode(login.encode()).decode()
del login
authority = "terminal.66-175-217-106.sslip.io" if public else f"127.0.0.1:{target}"
origin = ("https://" if public else "http://") + authority
socket_base = ("wss://" if public else "ws://") + authority

# Explicitly avoid system proxy settings for the authenticated loopback request.
os.environ["NO_PROXY"] = "*"
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def status(headers, path="/"):
    try:
        with opener.open(urllib.request.Request(origin + path, headers=headers), timeout=5) as response:
            response.read()
            return response.status
    except urllib.error.HTTPError as error:
        return error.code


def connect(headers, ws_origin=origin, host=authority, path="/ws"):
    return create_connection(
        socket_base + path, header=headers, origin=ws_origin,
        host=host, subprotocols=["tty"] if path == "/ws" else ["binary"], timeout=8,
    )


def expect_upgrade_denial(headers, expected_status, ws_origin=origin, path="/ws"):
    try:
        socket = connect(headers, ws_origin, path=path)
    except WebSocketBadStatusException as error:
        assert error.status_code == expected_status, "Unexpected WebSocket rejection"
        return
    socket.close()
    raise AssertionError("WebSocket upgrade unexpectedly succeeded")


def receive(socket, marker):
    output = b""
    while marker not in output:
        data = socket.recv()
        if not data:
            raise AssertionError("Terminal connection closed before the expected output")
        if isinstance(data, bytes) and data.startswith(b"0"):
            output += data[1:]


def open_terminal():
    socket = connect({"Authorization": authorization})
    socket.send_binary(json.dumps({"AuthToken": "", "columns": 100, "rows": 24}).encode())
    return socket


assert status({}) == 401, "Unauthenticated HTTP must be denied"
assert status({"Authorization": "Basic b3BlcmF0b3I6d3Jvbmc="}) == 401, "Incorrect password must be denied"
assert status({"Authorization": authorization}) == 200, "Valid password must reach ttyd"
expect_upgrade_denial({}, 401)
expect_upgrade_denial({"Authorization": authorization}, 403, "https://example.invalid")
if target == "4318":
    # Simulate the Host and Origin added by a browser using the SSH tunnel's local port.
    forwarded = "127.0.0.1:4328"
    connect({"Authorization": authorization}, f"http://{forwarded}", forwarded).close()
if public:
    desktop_path = "/desktop/websockify"
    assert status({}, "/desktop/") == 401, "Unauthenticated desktop must be denied"
    assert status({"Authorization": authorization}, "/desktop/") == 200
    expect_upgrade_denial({}, 401, path=desktop_path)
    expect_upgrade_denial({"Authorization": authorization}, 403, "https://example.invalid", desktop_path)
    desktop = connect({"Authorization": authorization}, path=desktop_path)
    try:
        assert desktop.recv().startswith(b"RFB "), "Expected the live VNC protocol greeting"
    finally:
        desktop.close()

value = uuid4().hex
first = open_terminal()
try:
    first.send_binary(f"0export CLOUDHAND_TERMINAL_PROBE={value}; printf 'first_%s\\n' \"$CLOUDHAND_TERMINAL_PROBE\"\r".encode())
    receive(first, f"first_{value}".encode())
finally:
    first.close()

second = open_terminal()
try:
    second.send_binary(b"0printf 'second_%s\\n' \"$CLOUDHAND_TERMINAL_PROBE\"; unset CLOUDHAND_TERMINAL_PROBE\r")
    receive(second, f"second_{value}".encode())
finally:
    second.close()

print("Authenticated HTTP and WebSocket access, origin rejection, and shell state on reconnect verified.")
