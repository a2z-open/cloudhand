"""CloudHand's outbound-only, text report connector. Python 3.10+."""
from __future__ import annotations

import argparse
import base64
from contextlib import contextmanager
import ctypes
import hashlib
import http.client
import json
import os
from pathlib import Path
import plistlib
import re
import secrets
import socket
import sqlite3
import ssl
import stat
import subprocess
import sys
import time
from urllib.parse import urlsplit
from uuid import uuid4

if __package__:
    from .power import closed_lid_block_reason, read_power_status
    from .notes_cursor import NotesError, validate_title
    from .ocu_notes import check_paired_access, create_paired_note
else:
    from power import closed_lid_block_reason, read_power_status
    from notes_cursor import NotesError, validate_title
    from ocu_notes import check_paired_access, create_paired_note

WINDOWS = sys.platform == "win32"
MAC = sys.platform == "darwin"
MAX_TEXT_BYTES = 256 * 1024
MAX_SHARE_BYTES = 6000
MAX_RESPONSE_BYTES = 2 * 1024 * 1024
INTERVAL = 5
LOGIN_LABEL = "com.cloudhand.report-inbox"
FILENAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9 _.-]{0,115}\.txt\Z", re.ASCII | re.IGNORECASE)
RESERVED = {"CON", "PRN", "AUX", "NUL"} | {
    f"{name}{index}" for name in ("COM", "LPT") for index in range(1, 10)
}
DESKTOP_ACTIONS = ("open-calculator", "open-editor", "center-pointer")
NOTES_ACTIONS = ("open-notes", "create-note")
DESKTOP_ACTION_PROTOCOL = 1
NOTES_ACTION_PROTOCOL = 2
ACTION_LEASE_MS = 90_000


class ConnectorError(Exception):
    pass


class DeliveryError(ConnectorError):
    pass


class RemoteError(ConnectorError):
    def __init__(self, status: int):
        super().__init__(f"CloudHand returned HTTP {status}.")
        self.status = status


def checked_origin(value: str) -> str:
    try:
        url = urlsplit(value)
        port = url.port
    except ValueError:
        raise ConnectorError("Enter a valid HTTPS site address.") from None
    if (
        url.scheme != "https" or not url.hostname or url.username is not None
        or url.password is not None or url.path not in ("", "/") or url.query
        or url.fragment or port == 0 or not re.fullmatch(r"[A-Za-z0-9.:\-]+", url.hostname)
        or any(char.isspace() for char in value)
    ):
        raise ConnectorError("Enter the HTTPS site address without a path or sign-in details.")
    return f"https://{url.netloc.lower()}"


class Cloud:
    def __init__(self, origin: str, token: str | None = None):
        address = urlsplit(checked_origin(origin))
        self.host = address.hostname
        self.port = address.port
        self.token = token

    def call(self, op: str, **fields):
        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if self.token is not None:
            headers["X-CloudHand-Device"] = self.token
        connection = http.client.HTTPSConnection(
            self.host, self.port, timeout=15, context=ssl.create_default_context()
        )
        try:
            connection.request("POST", "/device/v1", json.dumps({"op": op, **fields}), headers)
            response = connection.getresponse()
            if response.status != 200:
                raise RemoteError(response.status)
            body = response.read(MAX_RESPONSE_BYTES + 1)
            if len(body) > MAX_RESPONSE_BYTES:
                raise ConnectorError("CloudHand returned a response that was too large.")
            try:
                data = json.loads(body)
                if not isinstance(data, dict):
                    raise ValueError
                return data
            except ValueError:
                raise ConnectorError("CloudHand returned an invalid response.") from None
        finally:
            connection.close()


def default_state() -> Path:
    if WINDOWS:
        return Path(os.environ["LOCALAPPDATA"]) / "CloudHand" / "Report Inbox"
    if MAC:
        return Path.home() / "Library" / "Application Support" / "CloudHand Report Inbox"
    return Path.home() / ".local" / "state" / "cloudhand-report-inbox"


def prepare_state(directory: Path) -> Path:
    directory = directory.expanduser().absolute()
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or is_link(info):
        raise ConnectorError("Choose a regular local folder for connector state.")
    if not WINDOWS:
        if info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ConnectorError("Choose a state folder that only your account can access.")
    return directory.resolve()


class Blob(ctypes.Structure):
    _fields_ = [("size", ctypes.c_uint32), ("data", ctypes.POINTER(ctypes.c_ubyte))]


def dpapi(data: bytes, *, encrypt: bool) -> bytes:
    buffer = (ctypes.c_ubyte * len(data)).from_buffer_copy(data)
    source, result = Blob(len(data), buffer), Blob()
    crypt = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    kernel.LocalFree.restype = ctypes.c_void_p
    transform = crypt.CryptProtectData if encrypt else crypt.CryptUnprotectData
    transform.argtypes = [
        ctypes.POINTER(Blob), ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p,
        ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(Blob),
    ]
    transform.restype = ctypes.c_int
    if not transform(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(result)):
        raise ConnectorError("Windows could not access the credential for this account.")
    try:
        return ctypes.string_at(result.data, result.size)
    finally:
        kernel.LocalFree(result.data)


def atomic_json(path: Path, value: dict) -> None:
    temporary = path.with_name(f".{path.name}.{secrets.token_hex(12)}")
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            json.dump(value, file)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def pairing_path(directory: Path) -> Path:
    return directory / "pairing.json"


def valid_credential(value) -> bool:
    return isinstance(value, str) and bool(re.fullmatch(r"[!-~]{1,512}", value))


def load_pairing(directory: Path) -> dict | None:
    path = pairing_path(directory)
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if is_link(info) or not stat.S_ISREG(info.st_mode):
        raise ConnectorError("Connector pairing data is invalid.")
    if not WINDOWS and (info.st_uid != os.getuid() or info.st_mode & 0o077):
        raise ConnectorError("Connector pairing data has unsafe access permissions. Re-pair locally.")
    config = json.loads(path.read_text(encoding="utf-8"))
    if WINDOWS:
        config["token"] = dpapi(base64.b64decode(config["protectedToken"]), encrypt=False).decode("ascii")
    if not valid_credential(config.get("token")):
        raise ConnectorError("Connector pairing data is invalid.")
    return config


def is_link(info: os.stat_result) -> bool:
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_file_attributes", 0) & 0x400)


def identity(info: os.stat_result) -> tuple[int, int]:
    return info.st_dev, info.st_ino


def folder_identity(folder: Path) -> tuple[int, int]:
    info = folder.lstat()
    if is_link(info) or not stat.S_ISDIR(info.st_mode) or not info.st_ino:
        raise DeliveryError("approved_folder_unavailable")
    return identity(info)


def pair(directory: Path, origin: str, code: str, folder: Path, name: str,
         open_editor: bool, thermal_gate: bool, desktop_actions: bool = False, notes_actions: bool = False) -> None:
    if notes_actions and not MAC:
        raise ConnectorError("Apple Notes actions are available only on macOS.")
    if load_pairing(directory) is not None:
        raise ConnectorError("Already paired. Revoke this pairing before connecting again.")
    origin = checked_origin(origin)
    folder = folder.expanduser().absolute()
    try:
        folder_identity(folder)
        folder = folder.resolve(strict=True)
        folder_id = folder_identity(folder)
    except (OSError, DeliveryError):
        raise ConnectorError("Choose an existing regular folder for reports.") from None
    name = name.strip()
    if not name or len(name) > 80:
        raise ConnectorError("Enter a device name of 1–80 characters.")
    folder_label = folder.name or "Selected folder"
    result = Cloud(origin).call(
        "exchange", code=code.strip(), name=name, folderLabel=folder_label[:80], openEditor=open_editor,
        **({"desktopActions": True} if desktop_actions else {}),
        **({"notesActions": True, "platform": "macos"} if notes_actions else {}),
    )
    token = result.get("token")
    device_id = result.get("deviceId")
    if not valid_credential(token) or not valid_credential(device_id):
        raise ConnectorError("CloudHand returned invalid pairing details.")
    config = dict(
        origin=origin, deviceId=device_id, folder=str(folder), folderId=folder_id,
        openEditor=open_editor, thermalGate=thermal_gate,
        desktopActions=desktop_actions,
        notesActions=notes_actions,
    )
    if WINDOWS:
        config["protectedToken"] = base64.b64encode(dpapi(token.encode("ascii"), encrypt=True)).decode("ascii")
    else:
        config["token"] = token
    atomic_json(pairing_path(directory), config)
    (directory / "paused").unlink(missing_ok=True)


class Folder:
    def __init__(self, config: dict):
        self.path = Path(config["folder"])
        self.expected = tuple(config["folderId"])
        self.fd = None

    def check(self) -> None:
        if self.path.resolve(strict=True) != self.path or folder_identity(self.path) != self.expected:
            raise DeliveryError("approved_folder_unavailable")

    def __enter__(self):
        self.check()
        if not WINDOWS:
            self.fd = os.open(self.path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            if identity(os.fstat(self.fd)) != self.expected:
                os.close(self.fd)
                raise DeliveryError("approved_folder_unavailable")
        return self

    def __exit__(self, *_):
        if self.fd is not None:
            os.close(self.fd)

    def stat(self, name: str) -> os.stat_result:
        if WINDOWS:
            self.check()
            return (self.path / name).lstat()
        return os.stat(name, dir_fd=self.fd, follow_symlinks=False)

    def create(self, name: str, data: bytes) -> tuple[int, int]:
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0)
        if WINDOWS:
            self.check()
            fd = os.open(self.path / name, flags, 0o600)
        else:
            fd = os.open(name, flags | os.O_NOFOLLOW, 0o600, dir_fd=self.fd)
        try:
            with os.fdopen(fd, "wb") as file:
                file.write(data)
                file.flush()
                os.fsync(file.fileno())
                return identity(os.fstat(file.fileno()))
        except OSError:
            self.remove(name)
            raise

    def link(self, stage: str, name: str) -> None:
        if WINDOWS:
            self.check()
            # On Windows rename fails if the target exists, including a symlink.
            os.rename(self.path / stage, self.path / name)
        else:
            os.link(stage, name, src_dir_fd=self.fd, dst_dir_fd=self.fd, follow_symlinks=False)
            os.fsync(self.fd)

    def remove(self, name: str) -> None:
        try:
            if WINDOWS:
                self.check()
                (self.path / name).unlink()
            else:
                os.unlink(name, dir_fd=self.fd)
        except FileNotFoundError:
            pass


def safe_filename(name) -> bool:
    return (
        isinstance(name, str) and bool(FILENAME.fullmatch(name))
        and ".." not in name and name[-5] not in ". "
        and name.split(".", 1)[0].rstrip(" ").upper() not in RESERVED
    )


def checked_job(raw: dict) -> tuple[str, str, bytes, bool]:
    name = raw.get("filename")
    report = raw.get("text")
    open_editor = raw.get("openEditor")
    if (
        not safe_filename(name) or not isinstance(report, str) or not isinstance(open_editor, bool)
    ):
        raise DeliveryError("invalid_report")
    try:
        data = report.encode("utf-8")
    except UnicodeEncodeError:
        raise DeliveryError("invalid_report") from None
    if len(data) > MAX_TEXT_BYTES or b"\0" in data:
        raise DeliveryError("invalid_report")
    return raw["id"], name, data, open_editor


def windows_system_app(name: str) -> str:
    buffer = ctypes.create_unicode_buffer(32768)
    length = ctypes.windll.kernel32.GetSystemDirectoryW(buffer, len(buffer))
    if not 0 < length < len(buffer):
        raise OSError("Windows system directory unavailable")
    return str(Path(buffer.value) / name)


def open_report(path: Path) -> None:
    if MAC:
        command = ["/usr/bin/open", "-a", "/System/Applications/TextEdit.app", str(path)]
    elif WINDOWS:
        command = [windows_system_app("notepad.exe"), str(path)]
    else:
        raise OSError("No supported editor on this platform")
    subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


class Point(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


class Size(ctypes.Structure):
    _fields_ = [("width", ctypes.c_double), ("height", ctypes.c_double)]


class Rect(ctypes.Structure):
    _fields_ = [("origin", Point), ("size", Size)]


def require_windows_desktop():
    kernel = ctypes.windll.kernel32
    session = ctypes.c_uint32()
    if (
        not kernel.ProcessIdToSessionId(os.getpid(), ctypes.byref(session))
        or session.value != ctypes.c_uint32(kernel.WTSGetActiveConsoleSessionId()).value
    ):
        raise DeliveryError("desktop_session_unavailable")
    user = ctypes.windll.user32
    user.OpenInputDesktop.restype = ctypes.c_void_p
    user.GetUserObjectInformationW.argtypes = [
        ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32),
    ]
    user.CloseDesktop.argtypes = [ctypes.c_void_p]
    # DESKTOP_READOBJECTS and UOI_NAME. A locked Windows desktop is not Default.
    desktop = user.OpenInputDesktop(0, False, 1)
    if not desktop:
        raise DeliveryError("desktop_session_unavailable")
    try:
        name = ctypes.create_unicode_buffer(256)
        needed = ctypes.c_uint32()
        if not user.GetUserObjectInformationW(desktop, 2, name, ctypes.sizeof(name), ctypes.byref(needed)):
            raise DeliveryError("desktop_session_unavailable")
        if name.value.casefold() != "default":
            raise DeliveryError("desktop_session_unavailable")
    finally:
        user.CloseDesktop(desktop)
    return user


def require_mac_desktop():
    if os.stat("/dev/console").st_uid != os.getuid():
        raise DeliveryError("desktop_session_unavailable")
    cg = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
    cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
    cg.CGSessionCopyCurrentDictionary.restype = ctypes.c_void_p
    cg.CGMainDisplayID.restype = ctypes.c_uint32
    cf.CFRelease.argtypes = [ctypes.c_void_p]
    cf.CFDictionaryGetValue.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    cf.CFDictionaryGetValue.restype = ctypes.c_void_p
    cf.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]
    cf.CFStringCreateWithCString.restype = ctypes.c_void_p
    cf.CFBooleanGetValue.argtypes = [ctypes.c_void_p]
    cf.CFBooleanGetValue.restype = ctypes.c_bool
    cf.CFGetTypeID.argtypes = [ctypes.c_void_p]
    cf.CFGetTypeID.restype = cf.CFBooleanGetTypeID.restype = ctypes.c_ulong
    session = cg.CGSessionCopyCurrentDictionary()
    if not session or not cg.CGMainDisplayID():
        if session:
            cf.CFRelease(session)
        raise DeliveryError("desktop_session_unavailable")
    try:
        # Some macOS versions omit the screen-lock key while the display is unlocked.
        lock_key = cf.CFStringCreateWithCString(None, b"CGSSessionScreenIsLocked", 0x08000100)
        if not lock_key:
            raise DeliveryError("desktop_session_unavailable")
        try:
            locked = cf.CFDictionaryGetValue(session, lock_key)
            if locked and (cf.CFGetTypeID(locked) != cf.CFBooleanGetTypeID() or cf.CFBooleanGetValue(locked)):
                raise DeliveryError("desktop_session_unavailable")
        finally:
            cf.CFRelease(lock_key)
    finally:
        cf.CFRelease(session)
    return cg


def require_fresh_action(deadline_ms: int) -> None:
    if time.time_ns() // 1_000_000 >= deadline_ms:
        raise DeliveryError("desktop_action_expired")


def perform_desktop_action(action: str, deadline_ms: int, title: str | None = None) -> str | None:
    if action not in DESKTOP_ACTIONS and not (MAC and action in NOTES_ACTIONS):
        raise DeliveryError("invalid_desktop_action")
    if MAC:
        cg = require_mac_desktop()
        if action == "create-note":
            return create_paired_note(title, before_action=lambda: require_fresh_action(deadline_ms))
        if action == "center-pointer":
            cg.CGDisplayBounds.argtypes = [ctypes.c_uint32]
            cg.CGDisplayBounds.restype = Rect
            cg.CGWarpMouseCursorPosition.argtypes = [Point]
            bounds = cg.CGDisplayBounds(cg.CGMainDisplayID())
            if bounds.size.width <= 0 or bounds.size.height <= 0:
                raise DeliveryError("desktop_session_unavailable")
            target = Point(bounds.origin.x + bounds.size.width / 2, bounds.origin.y + bounds.size.height / 2)
            require_fresh_action(deadline_ms)
            if cg.CGWarpMouseCursorPosition(target) != 0:
                raise DeliveryError("desktop_action_failed")
            return
        app = {"open-calculator": "Calculator", "open-editor": "TextEdit", "open-notes": "Notes"}[action]
        command = ["/usr/bin/open", "-a", f"/System/Applications/{app}.app"]
    elif WINDOWS:
        user = require_windows_desktop()
        if action == "center-pointer":
            width, height = user.GetSystemMetrics(0), user.GetSystemMetrics(1)
            if width <= 0 or height <= 0:
                raise DeliveryError("desktop_session_unavailable")
            require_fresh_action(deadline_ms)
            if not user.SetCursorPos(width // 2, height // 2):
                raise DeliveryError("desktop_action_failed")
            return
        app = "calc.exe" if action == "open-calculator" else "notepad.exe"
        command = [windows_system_app(app)]
    else:
        raise DeliveryError("desktop_session_unavailable")
    require_fresh_action(deadline_ms)
    if WINDOWS:
        subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return
    launched = subprocess.run(
        command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10,
    )
    if launched.returncode != 0:
        raise DeliveryError("desktop_action_failed")


def matching_file(folder: Folder, name: str, expected: tuple[int, int]) -> bool:
    try:
        info = folder.stat(name)
    except FileNotFoundError:
        return False
    return stat.S_ISREG(info.st_mode) and not is_link(info) and identity(info) == expected


class Receipts:
    def __init__(self, directory: Path):
        self.connection = sqlite3.connect(directory / "receipts.sqlite3")
        self.connection.execute("""CREATE TABLE IF NOT EXISTS receipts (
            device TEXT NOT NULL, job TEXT NOT NULL, filename TEXT NOT NULL,
            fingerprint TEXT NOT NULL, stage TEXT NOT NULL, disk_device TEXT NOT NULL,
            inode TEXT NOT NULL, saved INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (device, job)
        )""")
        self.connection.execute("""CREATE TABLE IF NOT EXISTS desktop_receipts (
            device TEXT NOT NULL, job TEXT NOT NULL, action TEXT NOT NULL,
            result TEXT NOT NULL, engine TEXT, PRIMARY KEY (device, job)
        )""")
        columns = self.connection.execute("PRAGMA table_info(desktop_receipts)")
        if not any(column[1] == "engine" for column in columns):
            self.connection.execute("ALTER TABLE desktop_receipts ADD COLUMN engine TEXT")

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.connection.close()

    def desktop(self, config: dict, raw: dict, poll_started_ms: int) -> str | None:
        action = raw.get("action")
        if action in NOTES_ACTIONS:
            if not MAC or config.get("notesActions") is not True:
                raise DeliveryError("desktop_action_not_approved")
        elif action not in DESKTOP_ACTIONS:
            raise DeliveryError("invalid_desktop_action")
        elif config.get("desktopActions") is not True:
            raise DeliveryError("desktop_action_not_approved")
        receipt_action = action
        title = raw.get("title")
        if action == "create-note":
            try:
                validate_title(title)
            except NotesError:
                raise DeliveryError("invalid_note_title") from None
            receipt_action += ":" + hashlib.sha256(title.encode("utf-8")).hexdigest()
        elif "title" in raw:
            raise DeliveryError("invalid_note_title")
        device_job = (config["deviceId"], raw["id"])
        row = self.connection.execute(
            "SELECT action, result, engine FROM desktop_receipts WHERE device=? AND job=?", device_job,
        ).fetchone()
        if row:
            if row[0] != receipt_action:
                raise DeliveryError("job_conflict")
            if row[1] != "done":
                raise DeliveryError(row[1])
            return row[2]
        expires_at_ms = raw.get("expiresAtMs")
        if type(expires_at_ms) is not int:
            raise DeliveryError("invalid_desktop_deadline")
        # Bound the lease against both the signed-in computer's clock and the start
        # of this HTTPS exchange, including time spent asleep or waiting for a reply.
        deadline_ms = min(expires_at_ms, poll_started_ms + ACTION_LEASE_MS)
        require_fresh_action(deadline_ms)
        # An interrupted action is never attempted again, even under a new lease.
        with self.connection:
            self.connection.execute(
                "INSERT INTO desktop_receipts (device, job, action, result) VALUES (?, ?, ?, 'desktop_action_unconfirmed')",
                (*device_job, receipt_action),
            )
        engine = None
        try:
            if action == "create-note":
                engine = perform_desktop_action(action, deadline_ms, title)
            else:
                perform_desktop_action(action, deadline_ms)
            result = "done"
        except DeliveryError as failure:
            result = str(failure)
        except NotesError as failure:
            result = "notes_" + failure.code
        except subprocess.TimeoutExpired:
            result = "desktop_action_unconfirmed"
        except OSError:
            result = "desktop_action_failed"
        with self.connection:
            self.connection.execute("UPDATE desktop_receipts SET result=?, engine=? WHERE device=? AND job=?", (result, engine, *device_job))
        if result != "done":
            raise DeliveryError(result)
        return engine

    def deliver(self, config: dict, raw: dict) -> None:
        job, filename, data, wants_editor = checked_job(raw)
        device_job = (config["deviceId"], job)
        fingerprint = hashlib.sha256(data + (b"\1" if wants_editor else b"\0")).hexdigest()
        row = self.connection.execute(
            "SELECT filename, fingerprint, stage, disk_device, inode, saved FROM receipts WHERE device=? AND job=?",
            device_job,
        ).fetchone()
        if row and row[:2] != (filename, fingerprint):
            raise DeliveryError("job_conflict")
        if row and row[5]:
            return
        with Folder(config) as folder:
            if row:
                stage = row[2]
                file_id = (int(row[3]), int(row[4]))
            else:
                stage = f".cloudhand-{secrets.token_hex(16)}.tmp"
                file_id = folder.create(stage, data)
                with self.connection:
                    self.connection.execute(
                        "INSERT INTO receipts VALUES (?, ?, ?, ?, ?, ?, ?, 0)",
                        (*device_job, filename, fingerprint, stage, *map(str, file_id)),
                    )
            if not matching_file(folder, filename, file_id):
                if not matching_file(folder, stage, file_id):
                    raise DeliveryError("report_receipt_unavailable")
                try:
                    folder.link(stage, filename)
                except FileExistsError:
                    with self.connection:
                        self.connection.execute("DELETE FROM receipts WHERE device=? AND job=?", device_job)
                    folder.remove(stage)
                    raise DeliveryError("filename_already_exists") from None
                if not matching_file(folder, filename, file_id):
                    raise DeliveryError("report_receipt_unavailable")
            # Commit before launching an editor. A retry must never launch it twice.
            with self.connection:
                self.connection.execute("UPDATE receipts SET saved=1 WHERE device=? AND job=?", device_job)
            try:
                if matching_file(folder, stage, file_id):
                    folder.remove(stage)
                if wants_editor and config["openEditor"]:
                    folder.check()
                    if matching_file(folder, filename, file_id):
                        open_report(folder.path / filename)
            except (OSError, DeliveryError):
                print("Report saved. The optional cleanup or editor launch did not complete.", file=sys.stderr)


@contextmanager
def local_lock(directory: Path):
    path = directory / "inbox.lock"
    flags = os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)
    with os.fdopen(os.open(path, flags, 0o600), "r+b", buffering=0) as lock:
        if WINDOWS:
            import msvcrt
            if not os.fstat(lock.fileno()).st_size:
                lock.write(b"\0")
            for attempt in range(400):
                lock.seek(0)
                try:
                    msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                    break
                except OSError:
                    if attempt == 399:
                        raise ConnectorError("Another connector operation is still running.") from None
                    time.sleep(0.1)
        else:
            import fcntl
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        yield


def power_allows(config: dict) -> bool:
    if not config["thermalGate"]:
        return True
    reason = closed_lid_block_reason(read_power_status())
    if reason:
        print(f"Waiting for safe power conditions. {reason}", file=sys.stderr)
    return not reason


def poll_once(directory: Path) -> str:
    with local_lock(directory):
        if (directory / "paused").exists():
            return "paused"
        config = load_pairing(directory)
        if config is None:
            return "unpaired"
        if not power_allows(config):
            return "power_blocked"
        cloud = Cloud(config["origin"], config["token"])
        poll_started_ms = time.time_ns() // 1_000_000
        protocol = {}
        if MAC and config.get("notesActions") is True:
            protocol["desktopActionProtocol"] = NOTES_ACTION_PROTOCOL
        elif config.get("desktopActions") is True:
            protocol["desktopActionProtocol"] = DESKTOP_ACTION_PROTOCOL
        response = cloud.call("poll", **protocol)
        if "job" in response and response["job"] is None:
            return "idle"
        raw = response.get("job")
        if not isinstance(raw, dict) or not valid_credential(raw.get("id")) or not valid_credential(raw.get("lease")):
            raise ConnectorError("CloudHand returned an invalid delivery job.")
        if (directory / "paused").exists() or not power_allows(config):
            return "deferred"
        desktop = raw.get("kind") == "desktopAction"
        outcome = "done" if desktop else "saved"
        error = None
        engine = None
        try:
            with Receipts(directory) as receipts:
                if desktop:
                    engine = receipts.desktop(config, raw, poll_started_ms)
                else:
                    receipts.deliver(config, raw)
        except DeliveryError as failure:
            outcome, error = "failed", str(failure)
        except OSError:
            outcome, error = "failed", "report_folder_io_error"
        if cloud.call(
            "ack", id=raw["id"], lease=raw["lease"], outcome=outcome,
            **({"error": error} if error else {}),
            **({"engine": engine} if engine and outcome == "done" else {}),
        ).get("ok") is not True:
            raise ConnectorError("CloudHand did not confirm the delivery receipt.")
        return outcome


def run(directory: Path, once: bool) -> None:
    while True:
        try:
            result = poll_once(directory)
            if result in ("saved", "done", "failed") or once:
                print(result)
            if once or result == "unpaired":
                return
        except RemoteError as failure:
            if failure.status in (401, 403):
                raise ConnectorError("The pairing is no longer authorized. Revoke it locally and pair again.") from None
            if once:
                raise
            print(str(failure), file=sys.stderr)
        except (OSError, http.client.HTTPException, ConnectorError):
            if once:
                raise
            print("The connector could not reach CloudHand or finish a receipt. Retrying.", file=sys.stderr)
        time.sleep(INTERVAL)


def set_login(directory: Path, enable: bool) -> None:
    script = str(Path(__file__).resolve())
    command = [str(Path(sys.executable).resolve()), script, "--state-dir", str(directory), "run"]
    if MAC:
        agent = Path.home() / "Library" / "LaunchAgents" / (LOGIN_LABEL + ".plist")
        if enable:
            agent.parent.mkdir(parents=True, exist_ok=True)
            with agent.open("wb") as stream:
                plistlib.dump({
                    "Label": LOGIN_LABEL,
                    "ProgramArguments": command,
                    "RunAtLoad": True,
                    "StandardOutPath": str(directory / "login.log"),
                    "StandardErrorPath": str(directory / "login.log"),
                }, stream)
        elif agent.exists():
            subprocess.run(
                ["/bin/launchctl", "bootout", f"gui/{os.getuid()}/{LOGIN_LABEL}"],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False,
            )
            agent.unlink()
    elif WINDOWS:
        import winreg
        executable = Path(command[0]).with_name("pythonw.exe")
        key_path = r"Software\Microsoft\Windows\CurrentVersion\Run"
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, key_path) as run_key:
            if enable:
                if not executable.is_file():
                    raise ConnectorError("Install Python with pythonw.exe to enable login startup.")
                command[0] = str(executable)
                quoted = subprocess.list2cmdline(command)
                if len(quoted) > 260:
                    raise ConnectorError("Move the connector to a shorter folder path to enable login startup.")
                winreg.SetValueEx(run_key, LOGIN_LABEL, 0, winreg.REG_SZ, quoted)
            else:
                try:
                    winreg.DeleteValue(run_key, LOGIN_LABEL)
                except FileNotFoundError:
                    pass
    elif enable:
        raise ConnectorError("Login startup is available on macOS and Windows.")


SETUP_TITLE = "CloudHand Report Inbox"


class MacDialogs:
    def call(self, body: str, *arguments: str) -> str | None:
        script = [
            "/usr/bin/osascript", "-e", "on run argv", "-e", "try", "-e", body,
            "-e", "on error errText number errCode",
            "-e", "if errCode is -128 then return missing value",
            "-e", "error errText number errCode", "-e", "end try", "-e", "end run",
            "--", SETUP_TITLE, *arguments,
        ]
        result = subprocess.run(script, capture_output=True, text=True)
        if result.returncode:
            raise ConnectorError("The macOS setup dialog could not open. Use the pair command with a local folder.")
        value = result.stdout.removesuffix("\n")
        return None if value == "missing value" else value

    def ask(self, prompt: str, initial: str = "", *, secret: bool = False) -> str | None:
        hidden = " with hidden answer" if secret else ""
        return self.call(
            "return text returned of (display dialog (item 2 of argv) with title (item 1 of argv) "
            "default answer (item 3 of argv)" + hidden + ")",
            prompt, initial,
        )

    def folder(self) -> str | None:
        return self.call(
            'return POSIX path of (choose folder with prompt "Choose the folder where CloudHand may create new reports")'
        )

    def file(self) -> str | None:
        return self.call(
            'return POSIX path of (choose file with prompt "Choose one text file to share" '
            'of type {"public.plain-text"})'
        )

    def confirm(self, prompt: str) -> bool:
        return self.call(
            'return button returned of (display dialog (item 2 of argv) with title (item 1 of argv) '
            'buttons {"No", "Yes"} default button "No" cancel button "No")', prompt,
        ) == "Yes"

    def info(self, message: str) -> None:
        self.call(
            'display dialog (item 2 of argv) with title (item 1 of argv) buttons {"OK"} default button "OK"',
            message,
        )

    def close(self) -> None:
        pass


class TkDialogs:
    def __init__(self):
        try:
            import tkinter as tk
        except ImportError:
            raise ConnectorError("The folder picker is unavailable. Use the pair command with a local folder.") from None
        try:
            self.window = tk.Tk()
        except (tk.TclError, RuntimeError, OSError):
            raise ConnectorError("The folder picker is unavailable. Use the pair command with a local folder.") from None
        self.window.withdraw()

    def ask(self, prompt: str, initial: str = "", *, secret: bool = False) -> str | None:
        from tkinter import simpledialog

        return simpledialog.askstring(
            SETUP_TITLE, prompt, initialvalue=initial, show="*" if secret else "", parent=self.window,
        )

    def folder(self) -> str | None:
        from tkinter import filedialog

        return filedialog.askdirectory(
            title="Choose the folder where CloudHand may create new reports", mustexist=True, parent=self.window,
        )

    def file(self) -> str | None:
        from tkinter import filedialog

        return filedialog.askopenfilename(
            title="Choose one text file to share", filetypes=[("Text files", "*.txt")], parent=self.window,
        )

    def confirm(self, prompt: str) -> bool:
        from tkinter import messagebox

        return messagebox.askyesno(SETUP_TITLE, prompt, default="no", parent=self.window)

    def info(self, message: str) -> None:
        from tkinter import messagebox

        messagebox.showinfo(SETUP_TITLE, message, parent=self.window)

    def close(self) -> None:
        self.window.destroy()


def setup(directory: Path) -> bool:
    dialogs = MacDialogs() if MAC else TkDialogs()
    try:
        if load_pairing(directory) is not None:
            if (directory / "paused").exists():
                if not dialogs.confirm("This inbox is paused. Resume delivery?"):
                    return False
                (directory / "paused").unlink(missing_ok=True)
            dialogs.info("The inbox will now wait for reports on this computer.")
            return True
        origin = dialogs.ask("Enter the HTTPS address you use to open CloudHand.")
        if not origin:
            return False
        origin = checked_origin(origin.strip())
        code = dialogs.ask("Enter your one-time pairing code.", secret=True)
        if not code:
            return False
        name = dialogs.ask("What should CloudHand call this computer?", socket.gethostname()[:80])
        if not name:
            return False
        folder = dialogs.folder()
        if not folder or not dialogs.confirm(f"Allow {origin} to create new .txt reports in\n\n{folder}?"):
            return False
        editor = dialogs.confirm("Allow CloudHand to open a newly saved report in your text editor?")
        desktop_actions = dialogs.confirm(
            "Allow CloudHand to open Calculator or the system text editor, or move your pointer to "
            "the center of the main screen, when you later submit one of those actions on the site?"
        )
        notes_actions = MAC and dialogs.confirm(
            "Allow CloudHand to open Apple Notes and create new notes on this Mac when you confirm each request in CloudHand?"
        )
        thermal_gate = MAC and read_power_status().thermal != "unknown" and dialogs.confirm(
            "Receive laptop tasks only while connected to power and at normal temperature? "
            "This is useful on a dock. Your Mac will keep its current sleep settings."
        )
        with local_lock(directory):
            pair(directory, origin, code, Path(folder), name, editor, thermal_gate, desktop_actions, notes_actions)
        if dialogs.confirm("Start the report inbox automatically at your next sign-in?"):
            try:
                set_login(directory, True)
            except (OSError, ConnectorError):
                dialogs.info("Paired. Automatic startup could not be enabled.")
        dialogs.info("Paired. The inbox will now wait for reports on this computer.")
        return True
    finally:
        dialogs.close()


def read_shared_file(path: Path) -> str:
    flags = (
        os.O_RDONLY | getattr(os, "O_BINARY", 0)
        | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    )
    try:
        selected = path.lstat()
        if is_link(selected) or not stat.S_ISREG(selected.st_mode):
            raise ConnectorError("Choose a regular .txt file on this computer.")
        with os.fdopen(os.open(path, flags), "rb") as file:
            opened = os.fstat(file.fileno())
            if not stat.S_ISREG(opened.st_mode) or identity(selected) != identity(opened):
                raise ConnectorError("The selected file changed before it could be opened. Choose it again.")
            data = file.read(MAX_SHARE_BYTES + 1)
    except OSError:
        raise ConnectorError("The selected text file could not be opened.") from None
    if not data or len(data) > MAX_SHARE_BYTES or b"\0" in data:
        raise ConnectorError("Choose a nonempty UTF-8 text file of 6,000 bytes or less.")
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise ConnectorError("Save the selected file as UTF-8 text before sharing.") from None
    if not text.strip():
        raise ConnectorError("Choose a text file that contains more than whitespace.")
    return text


def share(directory: Path, path: Path | None, confirmed: bool) -> bool:
    config = load_pairing(directory)
    if config is None:
        raise ConnectorError("Pair this computer with CloudHand before sharing a file.")
    origin = checked_origin(config["origin"])
    dialogs = None
    try:
        if path is None or not confirmed:
            dialogs = MacDialogs() if MAC else TkDialogs()
        if path is None:
            selected = dialogs.file()
            if not selected:
                return False
            path = Path(selected)
        path = path.expanduser().absolute()
        if not safe_filename(path.name):
            raise ConnectorError("Choose a .txt file with a portable filename using letters, numbers, spaces, dots, underscores or hyphens.")
        prompt = (
            f"Share {path.name} with {origin}?\n\n"
            "Only this one file will be uploaded. The limit is 6,000 UTF-8 bytes. "
            "To include it in an Akamai request later, select it in CloudHand."
        )
        if not confirmed and not dialogs.confirm(prompt):
            return False
        with local_lock(directory):
            active = load_pairing(directory)
            if active is None or active["deviceId"] != config["deviceId"] or active["origin"] != origin:
                raise ConnectorError("The local pairing changed. Confirm the share again.")
            text = read_shared_file(path)
            result = Cloud(origin, active["token"]).call("share", id=str(uuid4()), name=path.name, text=text)
        if result.get("ok") is not True:
            raise ConnectorError("CloudHand could not confirm the upload.")
        if dialogs:
            dialogs.info(f"Shared {path.name} with CloudHand.")
        return True
    finally:
        if dialogs:
            dialogs.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state-dir", type=Path, default=default_state(), help="Private local connector state")
    sub = parser.add_subparsers(dest="command", required=True)
    pairing = sub.add_parser("pair", help="Approve delivery to a chosen local folder")
    pairing.add_argument("--origin", required=True)
    pairing.add_argument("--code", required=True)
    pairing.add_argument("--folder", required=True, type=Path)
    pairing.add_argument("--name", default=socket.gethostname()[:80])
    pairing.add_argument("--open-editor", action="store_true")
    pairing.add_argument("--desktop-actions", action="store_true", help="Allow three fixed desktop actions")
    pairing.add_argument("--notes-actions", action="store_true", help="Allow opening Apple Notes and creating notes on this Mac")
    pairing.add_argument("--thermal-gate", action="store_true", help="Require verified AC and nominal thermal status")
    worker = sub.add_parser("run", help="Wait for reports")
    worker.add_argument("--once", action="store_true")
    sub.add_parser("setup", help="Pair with the folder picker and start waiting for reports")
    sharing = sub.add_parser("share", help="Choose and explicitly share one small UTF-8 text file")
    sharing.add_argument("--file", type=Path, help="Select this file instead of opening a picker")
    sharing.add_argument("--confirm", action="store_true", help="Confirm upload of the file named by --file")
    sub.add_parser("pause", help="Temporarily pause local delivery")
    sub.add_parser("resume", help="Allow the running inbox to check for reports again")
    sub.add_parser("status", help="Show the local pairing and pause state")
    if MAC:
        sub.add_parser("request-notes-access", help="Ask macOS for Accessibility access for Apple Notes actions")
    sub.add_parser("revoke", help="Delete the local pairing credential and disable login startup")
    login = sub.add_parser("login", help="Opt in or out of running at sign-in")
    login.add_argument("startup", choices=("on", "off"))
    arguments = parser.parse_args()
    try:
        directory = prepare_state(arguments.state_dir)
        paused = directory / "paused"
        match arguments.command:
            case "pair":
                with local_lock(directory):
                    pair(directory, arguments.origin, arguments.code, arguments.folder, arguments.name,
                         arguments.open_editor, arguments.thermal_gate, arguments.desktop_actions, arguments.notes_actions)
                print("Paired.")
            case "setup":
                if setup(directory):
                    run(directory, False)
            case "run":
                run(directory, arguments.once)
            case "share":
                if arguments.confirm and arguments.file is None:
                    raise ConnectorError("Use --confirm only with an explicitly selected --file.")
                if share(directory, arguments.file, arguments.confirm):
                    print("File shared.")
            case "pause":
                atomic_json(paused, {})
                with local_lock(directory):
                    pass
                print("Paused.")
            case "resume":
                paused.unlink(missing_ok=True)
                print("Resumed.")
            case "revoke":
                atomic_json(paused, {})
                with local_lock(directory):
                    pairing_path(directory).unlink(missing_ok=True)
                    set_login(directory, False)
                    paused.unlink(missing_ok=True)
                print("Local credential removed. Revoke the device in CloudHand to invalidate it on the server.")
            case "status":
                config = load_pairing(directory)
                if config is None:
                    print("Unpaired.")
                else:
                    print("Paused." if paused.exists() else "Paired.")
                    print("Site:", config["origin"])
                    print("Approved folder:", config["folder"])
                    print("Desktop actions:", "enabled" if config.get("desktopActions") is True else "disabled")
                    if MAC:
                        print("Apple Notes actions:", "enabled" if config.get("notesActions") is True else "disabled")
            case "request-notes-access":
                config = load_pairing(directory)
                if not config or config.get("notesActions") is not True:
                    raise ConnectorError("Pair this Mac and allow Apple Notes actions during setup first.")
                try:
                    check_paired_access(prompt=True)
                except NotesError as failure:
                    raise ConnectorError(str(failure)) from None
                print("Accessibility access is available for this launcher.")
            case "login":
                if arguments.startup == "on" and load_pairing(directory) is None:
                    raise ConnectorError("Pair this device before enabling login startup.")
                set_login(directory, arguments.startup == "on")
                print("Login startup enabled for next sign-in." if arguments.startup == "on" else "Login startup disabled.")
        return 0
    except KeyboardInterrupt:
        return 0
    except ConnectorError as failure:
        print(str(failure), file=sys.stderr)
    except (OSError, http.client.HTTPException, ValueError, KeyError, sqlite3.Error):
        print("The connector could not finish. Check the site connection and local folder access.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
