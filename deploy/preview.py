#!/usr/bin/python3
import fcntl
import json
import mimetypes
import os
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler
from pathlib import Path
import re
import shutil
import socketserver
import stat
import sys
from urllib.parse import unquote, urlsplit
from uuid import uuid4

STORE = Path("/var/lib/cloudhand-preview")
SOCKET = Path("/run/cloudhand-preview/http.sock")
PREVIEW_URL = "https://preview.66-175-217-106.sslip.io/"
MAX_FILES = 2000
MAX_BYTES = 100 * 1024 * 1024
MAX_FILE_BYTES = 25 * 1024 * 1024
DIR_FLAGS = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
FILE_FLAGS = os.O_NONBLOCK | os.O_NOFOLLOW | os.O_RDONLY
RELEASE_ID = re.compile("[a-f0-9]{32}").fullmatch


@contextmanager
def fd(name, flags, parent=None):
    handle = os.open(name, flags, dir_fd=parent)
    try:
        yield handle
    finally:
        os.close(handle)


def releases(root):
    with fd("state.json", FILE_FLAGS, root) as handle:
        if not stat.S_ISREG(os.fstat(handle).st_mode):
            raise ValueError("Invalid preview state")
        state = json.loads(os.read(handle, 1024))
    if not isinstance(state, list) or not 1 <= len(state) <= 2:
        raise ValueError("Invalid preview state")
    if not all(isinstance(entry, str) and RELEASE_ID(entry) for entry in state):
        raise ValueError("Invalid preview release")
    return state


def set_releases(ids):
    temporary = STORE / (".state-" + uuid4().hex)
    try:
        with temporary.open("x") as handle:
            json.dump(ids, handle)
            handle.flush()
            os.fsync(handle.fileno())
        temporary.replace(STORE / "state.json")
    finally:
        temporary.unlink(missing_ok=True)


def publish(source):
    counts = {"entries": 0, "bytes": 0}

    def copy_files(source_fd, destination, depth=0):
        if depth > 24:
            raise ValueError("The project exceeds 24 levels of directories")
        for entry in os.scandir(source_fd):
            counts["entries"] += 1
            if counts["entries"] > MAX_FILES:
                raise ValueError(f"The project exceeds {MAX_FILES} entries")
            if entry.is_symlink():
                raise ValueError(f"Symbolic link rejected: {entry.name!r}")
            is_directory = entry.is_dir(follow_symlinks=False)
            if not is_directory and not entry.is_file(follow_symlinks=False):
                raise ValueError(f"Special file rejected: {entry.name!r}")
            if entry.name.startswith("."):
                continue
            target = destination / entry.name
            if is_directory:
                with fd(entry.name, DIR_FLAGS, source_fd) as child:
                    target.mkdir()
                    copy_files(child, target, depth + 1)
                continue
            with fd(entry.name, FILE_FLAGS, source_fd) as child, target.open("xb") as output:
                info = os.fstat(child)
                if not stat.S_ISREG(info.st_mode):
                    raise ValueError(f"Special file rejected: {entry.name!r}")
                if info.st_size > MAX_FILE_BYTES:
                    raise ValueError(f"File exceeds 25 MiB: {entry.name!r}")
                copied = 0
                while chunk := os.read(child, 65536):
                    copied += len(chunk)
                    counts["bytes"] += len(chunk)
                    if copied > MAX_FILE_BYTES or counts["bytes"] > MAX_BYTES:
                        raise ValueError("The project exceeds its upload size limit")
                    output.write(chunk)

    source = Path(source).absolute()
    resolved = source.resolve()
    if resolved == STORE or STORE in resolved.parents or resolved in STORE.parents:
        raise ValueError("Choose a build directory outside the preview storage tree")
    release = uuid4().hex
    destination = STORE / release
    destination.mkdir()
    try:
        with fd(source, DIR_FLAGS) as input_root:
            copy_files(input_root, destination)
        if not (destination / "index.html").is_file():
            raise ValueError("Build directory must contain index.html")
        with fd(STORE, DIR_FLAGS) as root:
            try:
                old = releases(root)
            except FileNotFoundError:
                old = []
        retained = [release, *old[:1]]
        set_releases(retained)
    except (OSError, ValueError):
        shutil.rmtree(destination, ignore_errors=True)
        raise
    # Keep the two active releases. Clean up abandoned copies from interrupted commands.
    for directory in STORE.iterdir():
        if RELEASE_ID(directory.name) and directory.name not in retained and not directory.is_symlink():
            shutil.rmtree(directory, ignore_errors=True)


def rollback():
    with fd(STORE, DIR_FLAGS) as root:
        ids = releases(root)
        if len(ids) != 2:
            raise ValueError("No prior published version is available")
        for release in ids:
            with fd(release, DIR_FLAGS, root) as version, fd("index.html", FILE_FLAGS, version) as index:
                if not stat.S_ISREG(os.fstat(index).st_mode):
                    raise ValueError("Published version has no regular index.html")
    set_releases(ids[::-1])


class PreviewHandler(BaseHTTPRequestHandler):
    def do_HEAD(self):
        self.serve_file(False)

    def do_GET(self):
        self.serve_file(True)

    def serve_file(self, body):
        try:
            path = unquote(urlsplit(self.path).path, errors="strict")
            parts = [part for part in path.split("/") if part]
            if len(parts) > 25 or any(part.startswith(".") or "\\" in part or "\0" in part for part in parts):
                raise ValueError("invalid path")
            if path.endswith("/") or not parts:
                parts.append("index.html")
            with fd(STORE, DIR_FLAGS) as root, fd(releases(root)[0], DIR_FLAGS, root) as release:
                self.serve_at(release, parts, body)
        except (OSError, ValueError, TypeError):
            self.send_error(404, "Project file unavailable")

    def serve_at(self, root, parts, body):
        if len(parts) > 1:
            with fd(parts[0], DIR_FLAGS, root) as directory:
                return self.serve_at(directory, parts[1:], body)
        with fd(parts[0], FILE_FLAGS, root) as handle:
            info = os.fstat(handle)
            if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_FILE_BYTES:
                raise ValueError("not a preview asset")
            content_type = mimetypes.guess_type(parts[0])[0] or "application/octet-stream"
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(info.st_size))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            if body:
                remaining = info.st_size
                try:
                    while remaining and (chunk := os.read(handle, min(remaining, 65536))):
                        self.wfile.write(chunk)
                        remaining -= len(chunk)
                except (BrokenPipeError, ConnectionResetError, TimeoutError):
                    self.close_connection = True

    def log_message(self, *_):
        pass


class PreviewServer(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True

    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(10)
        return connection, address


def main():
    os.umask(0o027)
    if sys.argv[1:] == ["serve"]:
        SOCKET.unlink(missing_ok=True)
        with PreviewServer(str(SOCKET), PreviewHandler) as server:
            SOCKET.chmod(0o660)
            server.serve_forever()
        return
    if len(sys.argv) != 2 or sys.argv[1] in ("--help", "-h"):
        print("Usage: cloudhand-publish BUILD_DIRECTORY | --rollback")
        return
    try:
        with (STORE / ".publish.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            if sys.argv[1] == "--rollback":
                rollback()
            else:
                publish(sys.argv[1])
    except (OSError, ValueError) as error:
        raise SystemExit(f"Preview unchanged. {error}") from None
    print(f"Owner-only project preview: {PREVIEW_URL}")


if __name__ == "__main__":
    main()
