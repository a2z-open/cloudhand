"""Exercise the report inbox over local HTTPS with a synthetic model reply.

Requires Node 22+, Python 3.10+, OpenSSL, and Caddy. No cloud credentials or
existing device state are used.
"""
import base64
from contextlib import contextmanager
import json
import os
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError
from urllib.request import HTTPSHandler, ProxyHandler, Request, build_opener
from uuid import uuid4


ROOT = Path(__file__).resolve().parents[1]
OWNER = "Basic " + base64.b64encode(b"operator:isolated-smoke-test").decode()
REPORT = "Synthetic status report — ready.\n"
RUNTIME = """
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRuntime } from './server/index.mjs';

const dataDir = process.argv[1];
const runtime = await createRuntime({
  dataDir,
  model: async () => 'Synthetic status report — ready.\\n',
  modelConfigured: () => true,
  toolList: async () => [],
  handoffsEnabled: true,
  handoffClock: () => Number(readFileSync(join(dataDir, 'clock'), 'utf8')),
});
const {port} = await runtime.listen(0);
appendFileSync(join(dataDir, 'port'), String(port));
"""


def wait_for(check, label):
    for _ in range(150):
        result = check()
        if result:
            return result
        time.sleep(0.05)
    raise AssertionError(f"Timed out waiting for {label}")


def command(*args, **kwargs):
    return subprocess.run(args, cwd=ROOT, check=True, capture_output=True, text=True, **kwargs).stdout.strip()


@contextmanager
def process(args, log, env=None):
    with log.open("w") as output:
        child = subprocess.Popen(args, cwd=ROOT, stdout=output, stderr=output, env=env)
        try:
            yield
        except Exception:
            output.flush()
            print(log.read_text(), file=sys.stderr)
            raise
        finally:
            child.terminate()
            child.wait(timeout=5)


def open_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def fixture_gateway(base, port, backend):
    cert = base / "certificate.pem"
    key = base / "key.pem"
    command("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
            "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
            "-out", cert, "-keyout", key)
    password_hash = command("caddy", "hash-password", "--plaintext", "isolated-smoke-test")
    owner = f"""  basic_auth {{
    operator {password_hash}
  }}
  header {{
    Cache-Control "no-store"
    X-Frame-Options "DENY"
  }}

  @wrongOrigin {{
    header Origin *
    not header Origin https://127.0.0.1:{port}
  }}
  respond @wrongOrigin 403

  reverse_proxy 127.0.0.1:4327 {{
    header_up Host 127.0.0.1:4327
    header_up -Authorization
    header_up Origin "^https://127.0.0.1:{port}$" "http://127.0.0.1:4327"
  }}
"""
    gateway = f"""{{
  admin off
  auto_https disable_redirects
  storage file_system {{
    root {base}/caddy-storage
  }}
}}

https://127.0.0.1:{port} {{
  bind 127.0.0.1
  tls {cert} {key}
{owner}}}
"""
    renderer = ROOT / "deploy/device-gateway.py"
    rendered = command(sys.executable, renderer, input=gateway).replace(
        "127.0.0.1:4327", f"127.0.0.1:{backend}"
    )
    config = base / "Caddyfile"
    config.write_text(rendered + "\n")
    return cert, config


def verify(base, origin, cert):
    trusted = ssl.create_default_context(cafile=cert)
    opener = build_opener(ProxyHandler({}), HTTPSHandler(context=trusted))

    def request(path, body=None, *, owner=False, token=None, expect=200, headers=None, method=None):
        headers = dict(headers or {})
        if owner:
            headers["Authorization"] = OWNER
        if token:
            headers["X-CloudHand-Device"] = token
        if body is not None:
            headers["Content-Type"] = "application/json"
        request = Request(origin + path, json.dumps(body).encode() if body is not None else None, headers, method=method)
        try:
            response = opener.open(request, timeout=4)
        except HTTPError as error:
            response = error
        with response:
            data = response.read()
            assert response.status == expect, f"{path}: expected {expect}, got {response.status}: {data!r}"
            if response.headers.get_content_type() == "application/json":
                return json.loads(data)

    def inbox():
        return request("/api/handoff", owner=True)

    def operation(path, payload, expect=200):
        return request("/api/handoff/" + path, payload, owner=True, expect=expect)

    def helper(name, *args, expected_error=None):
        env = dict(os.environ, SSL_CERT_FILE=str(cert))
        result = subprocess.run(
            [sys.executable, ROOT / "connector/connector.py", "--state-dir", base / name, *args],
            cwd=ROOT, env=env, capture_output=True, text=True, timeout=20,
        )
        if expected_error:
            assert result.returncode != 0 and expected_error in result.stderr, result.stderr
        else:
            assert result.returncode == 0, result.stderr
        return result.stdout.strip()

    def pair(name, folder):
        code = operation("pair", {})["code"]
        helper(name, "pair", "--origin", origin, "--code", code, "--folder", folder, "--name", name)
        details = next(device for device in inbox()["devices"] if device["name"] == name)
        request("/device/v1", {
            "op": "exchange", "code": code, "name": "Replay", "folderLabel": "Fixture", "openEditor": False,
        }, expect=401)
        return details["id"]

    def submit(name, delivery=None, expect=202):
        body = {
            "clientRequestId": f"smoke-{uuid4()}", "taskId": "acceptance",
            "input": f"Prepare synthetic report {name}.",
            "agent": {"name": "Atlas", "instructions": "Return the fixed sample report."},
        }
        if delivery:
            body["delivery"] = delivery
        response = request("/api/runs", body, owner=True, expect=expect)
        if expect != 202:
            return
        run_id = response["id"]
        wait_for(lambda: request(f"/api/runs/{run_id}", owner=True)["status"] == "complete", "cloud reply")
        return run_id

    def route(device_id, name, open_editor=False):
        return {"deviceId": device_id, "filename": name, "openEditor": open_editor}

    def state(run_id):
        return next(delivery for delivery in inbox()["deliveries"] if delivery["runId"] == run_id)["state"]

    request("/api/handoff", expect=401)
    request("/api/handoff/pair", {}, expect=401)
    request("/api/handoff/files", expect=401)
    request("/device/v1", expect=401)
    request("/device/v1/", {"op": "poll"}, expect=401)
    request("/device/v1", {"op": "poll"}, expect=401)
    request("/device/v1", {"op": "poll"}, headers={"Origin": origin}, expect=403)
    folder_a = base / "inbox-a"
    folder_b = base / "inbox-b"
    folder_a.mkdir()
    folder_b.mkdir()
    device_a = pair("helper-a", folder_a)
    device_b = pair("helper-b", folder_b)
    if sys.platform != "win32":
        token_a = json.loads((base / "helper-a" / "pairing.json").read_text())["token"]
        token_b = json.loads((base / "helper-b" / "pairing.json").read_text())["token"]
        request("/api/handoff", token=token_b, expect=401)
        request("/api/handoff", token=token_b, owner=True, expect=403)

    submit("path traversal", route(device_a, "../outside.txt"), expect=400)
    submit("absolute path", route(device_a, str(base / "outside.txt")), expect=400)
    submit("reserved filename", route(device_a, "CON.txt"), expect=400)
    submit("unapproved editor", route(device_a, "editor.txt", True), expect=422)
    helper("helper-a", "pause")
    first = submit("offline", route(device_a, "first.txt"))
    assert state(first) == "queued"
    assert helper("helper-a", "run", "--once") == "paused"
    assert helper("helper-b", "run", "--once") == "idle"
    assert list(folder_a.iterdir()) == list(folder_b.iterdir()) == []
    helper("helper-a", "resume")
    operation("device", {"deviceId": device_a, "action": "pause"})
    assert helper("helper-a", "run", "--once") == "idle"
    operation("device", {"deviceId": device_a, "action": "resume"})
    assert helper("helper-a", "run", "--once") == "saved"
    assert state(first) == "saved"
    assert (folder_a / "first.txt").read_bytes() == REPORT.encode()
    assert helper("helper-a", "run", "--once") == "idle"
    assert list(folder_a.iterdir()) == [folder_a / "first.txt"]

    target = folder_a / "conflict.txt"
    target.write_text("Preserve this original file.")
    second = submit("existing filename")
    delivery = operation("deliver", {"runId": second, **route(device_a, target.name)})
    assert helper("helper-a", "run", "--once") == "failed"
    assert state(second) == "failed"
    assert target.read_text() == "Preserve this original file."
    target.unlink()
    operation("control", {"id": delivery["id"], "action": "resume"})
    assert helper("helper-a", "run", "--once") == "saved"
    assert target.read_bytes() == REPORT.encode()

    if sys.platform != "win32":
        outside = base / "untouched.txt"
        outside.write_text("Outside fixture")
        (folder_a / "symlink.txt").symlink_to(outside)
        link = submit("existing symlink", route(device_a, "symlink.txt"))
        assert helper("helper-a", "run", "--once") == "failed"
        assert state(link) == "failed"
        assert (folder_a / "symlink.txt").is_symlink()
        assert outside.read_text() == "Outside fixture"

        isolated = submit("different connector", route(device_a, "isolation.txt"))
        job = request("/device/v1", {"op": "poll"}, token=token_a)["job"]
        acknowledgement = dict(op="ack", id=job["id"], lease=job["lease"], outcome="saved")
        request("/device/v1", acknowledgement, token=token_b, expect=409)
        assert state(isolated) == "leased"
        operation("device", {"deviceId": device_a, "action": "pause"})
        request("/device/v1", acknowledgement, token=token_a, expect=409)
        operation("device", {"deviceId": device_a, "action": "resume"})
        assert helper("helper-a", "run", "--once") == "saved"
        assert state(isolated) == "saved"

        retried = submit("lost lease", route(device_a, "lease.txt"))
        job = request("/device/v1", {"op": "poll"}, token=token_a)["job"]
        assert state(retried) == "leased"
        assert helper("helper-a", "run", "--once") == "idle"
        clock = base / "clock"
        clock.write_text(str(int(clock.read_text()) + 91_000))
        assert state(retried) == "queued"
        assert helper("helper-a", "run", "--once") == "saved"
        assert state(retried) == "saved"
        assert (folder_a / "lease.txt").read_bytes() == REPORT.encode()

    selected = base / "Notes.txt"
    selected.write_bytes(REPORT.encode())
    helper("helper-b", "share", "--confirm", expected_error="explicitly selected")
    invalid = base / "Invalid.txt"
    invalid.write_bytes(bytes([0xff, 0xfe]))
    helper("helper-b", "share", "--file", invalid, "--confirm", expected_error="UTF-8")
    assert request("/api/handoff/files", owner=True) == {"files": []}
    assert helper("helper-b", "share", "--file", selected, "--confirm") == "File shared."
    [shared] = request("/api/handoff/files", owner=True)["files"]
    assert set(shared) == {"id", "deviceId", "filename", "bytes", "createdAt"}
    assert (shared["filename"], shared["bytes"], shared["deviceId"]) == (
        selected.name, len(REPORT.encode()), device_b,
    )
    shared_path = "/api/handoff/files/" + shared["id"]
    assert request(shared_path, owner=True) == {"name": selected.name, "text": REPORT}
    request(shared_path, method="DELETE", owner=True, expect=403)
    request(shared_path, expect=401)
    share = {"op": "share", "id": shared["id"], "name": selected.name, "text": REPORT}
    if sys.platform != "win32":
        request(shared_path, token=token_b, owner=True, expect=403)
        request("/device/v1", share, token=token_a, expect=409)
        assert request("/device/v1", share, token=token_b) == {"ok": True, "id": shared["id"]}
        request("/device/v1", {**share, "text": "Changed content."}, token=token_b, expect=409)
        symlink = base / "Link.txt"
        symlink.symlink_to(selected)
        helper("helper-b", "share", "--file", symlink, "--confirm", expected_error="regular .txt")

    delete_header = {"X-CloudHand-Action": "delete-inbox-file"}
    request(shared_path, method="DELETE", headers=delete_header, expect=401)
    request(shared_path, method="DELETE", owner=True, headers=delete_header)
    request(shared_path, owner=True, expect=404)
    assert request("/api/handoff/files", owner=True) == {"files": []}
    assert selected.read_bytes() == REPORT.encode()
    if sys.platform != "win32":
        request("/device/v1", share, token=token_a, expect=409)
        request("/device/v1", share, token=token_b)
        request(shared_path, owner=True, expect=404)
        assert request("/api/handoff/files", owner=True) == {"files": []}

    third = submit("revocation", route(device_a, "revoked.txt"))
    operation("device", {"deviceId": device_a, "action": "revoke"})
    helper("helper-a", "run", "--once", expected_error="no longer authorized")
    assert state(third) == "cancelled"
    assert not (folder_a / "revoked.txt").exists()
    assert helper("helper-b", "run", "--once") == "idle"
    assert not list(folder_b.iterdir())


def main():
    with tempfile.TemporaryDirectory(prefix="cloudhand-handoff-smoke-") as directory:
        base = Path(directory)
        status = base / "port"
        (base / "clock").write_text(str(int(time.time() * 1000)))

        def backend_port():
            return status.read_text() if status.exists() else None

        with process(["node", "--input-type=module", "-e", RUNTIME, directory], base / "node.log"):
            backend = wait_for(backend_port, "Node runtime")
            port = open_port()
            cert, config = fixture_gateway(base, port, backend)
            with process(["caddy", "run", "--config", config, "--adapter", "caddyfile"], base / "caddy.log"):
                def proxy_ready():
                    try:
                        with socket.create_connection(("127.0.0.1", port), timeout=0.1):
                            return True
                    except OSError:
                        return False

                wait_for(proxy_ready, "local HTTPS gateway")
                verify(base, f"https://127.0.0.1:{port}", cert)
    print("Passed: isolated HTTPS pairing, owner/device separation, pause/resume, deferred delivery, lease recovery, file safety, explicit file sharing, deletion, and revocation.")


if __name__ == "__main__":
    main()
