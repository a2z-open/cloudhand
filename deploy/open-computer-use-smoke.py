"""Run on the cloud host as cloudhand to verify the private calculator bridge."""

import json
import socket

SOCKET = "/run/cloudhand-desktop-chat.sock"


def request(action):
    with socket.socket(socket.AF_UNIX) as peer:
        peer.settimeout(20)
        peer.connect(SOCKET)
        peer.sendall(json.dumps(action).encode() + b"\n")
        with peer.makefile("rb") as reader:
            return json.loads(reader.readline(8192))


capabilities = request({"kind": "capabilities"})
assert capabilities["ok"] is True and capabilities["openComputerUse"] is True
action = {"kind": "cloud-calculate", "left": 37, "operator": "*", "right": 24}
assert request(action) == {"ok": True, "engine": "open-computer-use", "result": "888"}
assert request({**action, "operator": "/", "right": 0}) == {"ok": False}
print("Open Computer Use verified 37 × 24 on the hosted Calculator display.")
