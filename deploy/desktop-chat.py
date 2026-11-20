#!/usr/bin/python3
"""Local, credential-checked bridge to the existing CloudHand X display."""

import base64
from concurrent.futures import ThreadPoolExecutor
import json
import os
import pwd
import socket
import struct
import subprocess
import tempfile
import threading
import time
import uuid

import ocu_scratchpad
import open_computer_use
from Xlib import X, Xatom, display, error
from Xlib.ext import shape, xtest

APPS = {
    "calculator": ("/usr/bin/xcalc", "Calculator"),
    "text-editor": ("/usr/bin/xedit", "Text Editor"),
    "terminal": ("/usr/bin/xterm", "CloudHand chat"),
}
BROWSER = "/usr/bin/netsurf-gtk"
REGIONS = {
    "top-left": (0, 0), "top": (0.5, 0), "top-right": (1, 0),
    "left": (0, 0.5), "center": (0.5, 0.5), "right": (1, 0.5),
    "bottom-left": (0, 1), "bottom": (0.5, 1), "bottom-right": (1, 1),
}
ACTION_LOCK = threading.Lock()
CAPTURE_LOCK = threading.Lock()


class OutsideScreen(ValueError):
    pass


def has_window(parent, matches, depth=2):
    for window in parent.query_tree().children:
        try:
            if matches(window):
                if window.get_attributes().map_state == X.IsViewable:
                    return True
            if depth and has_window(window, matches, depth - 1):
                return True
        except error.BadWindow:
            # A client closed the window while we were querying it.
            continue
    return False


def open_window(session, executable, title, content=None):
    instance = "cloudhand-" + uuid.uuid4().hex
    args = [executable, "-name", instance, "-title", title]
    with tempfile.TemporaryFile() as source:
        if content is not None:
            source.write(content)
            source.seek(0)
            args.extend(["-center", "-file", "-"])
        process = subprocess.Popen(args, stdin=source, close_fds=True)

    def matches(window):
        wm_class = window.get_wm_class()
        return wm_class and wm_class[0] == instance

    wait_for_window(session, process, matches)


def open_browser(session):
    pid_atom = session.intern_atom("_NET_WM_PID")
    process = subprocess.Popen([BROWSER, "about:blank"], stdin=subprocess.DEVNULL, close_fds=True)

    def matches(window):
        pid = window.get_full_property(pid_atom, Xatom.CARDINAL)
        return pid and len(pid.value) == 1 and int(pid.value[0]) == process.pid

    wait_for_window(session, process, matches)


def wait_for_window(session, process, matches):
    try:
        deadline = time.monotonic() + 2.5
        while time.monotonic() < deadline and process.poll() is None:
            if has_window(session.screen().root, matches):
                return
            time.sleep(0.07)
        raise RuntimeError("App window did not become visible")
    except BaseException:
        process.kill()
        process.wait()
        raise


def point_for(action, width, height):
    if set(action) == {"kind", "target"} and isinstance(action["target"], str):
        x_ratio, y_ratio = REGIONS[action["target"]]
        # Put named edge targets just inside the screen so the pointer is visible.
        x_margin, y_margin = min(22, width // 4), min(22, height // 4)
        return (round(x_margin + (width - 1 - 2 * x_margin) * x_ratio),
                round(y_margin + (height - 1 - 2 * y_margin) * y_ratio))
    if set(action) == {"kind", "x", "y"} and type(action["x"]) is int and type(action["y"]) is int:
        x, y = action["x"], action["y"]
        if 0 <= x < width and 0 <= y < height:
            return x, y
        raise OutsideScreen()
    raise ValueError("Invalid pointer action")


def click_pointer(session, root, x, y):
    with CAPTURE_LOCK:
        current = root.query_pointer()
        if not current.same_screen or (current.root_x, current.root_y) != (x, y):
            raise RuntimeError("Pointer moved before clicking")
        if current.mask & X.Button1Mask:
            raise RuntimeError("Left button is already held")
        # Check for protocol errors rather than relying on intermediate button
        # states while the destination window may have an active pointer grab.
        failures = error.CatchError()
        connection = session.display
        opcode = connection.get_extension_major(xtest.extname)
        for event_type in (X.ButtonPress, X.ButtonRelease):
            xtest.FakeInput(display=connection, onerror=failures, opcode=opcode,
                            event_type=event_type, detail=1, time=X.CurrentTime,
                            root=X.NONE, x=0, y=0)
        session.sync()
        if failures.get_error():
            raise RuntimeError("X11 could not verify the click")


def cursor_overlay(screen, clicking):
    # A framebuffer capture omits the native pointer sprite. Give the overlay
    # the same hotspot while letting all mouse events pass through to the app.
    root = screen.root
    width, height = 28, 34
    outline = [(1, 1), (2, 27), (9, 21), (14, 32), (20, 29), (15, 19), (26, 18)]
    inset = [(4, 6), (5, 22), (10, 17), (16, 28), (17, 27), (12, 16), (20, 16)]
    mask = root.create_pixmap(width, height, 1)
    brush = mask.create_gc(foreground=0)
    mask.fill_rectangle(brush, 0, 0, width, height)
    brush.change(foreground=1)
    mask.fill_poly(brush, X.Complex, X.CoordModeOrigin, outline)
    brush.free()

    picture = root.create_pixmap(width, height, screen.root_depth)
    ink = screen.default_colormap.alloc_named_color("#30233b").pixel
    accent = screen.default_colormap.alloc_named_color("#ffc35c" if clicking else "#63e7ed").pixel
    brush = picture.create_gc(foreground=ink)
    picture.fill_rectangle(brush, 0, 0, width, height)
    brush.change(foreground=accent)
    picture.fill_poly(brush, X.Complex, X.CoordModeOrigin, inset)
    brush.free()

    marker = root.create_window(0, 0, width, height, 0, screen.root_depth,
                                X.InputOutput, X.CopyFromParent,
                                background_pixmap=picture, override_redirect=True)
    marker.shape_mask(shape.SO.Set, shape.SK.Bounding, 0, 0, mask)
    marker.shape_rectangles(shape.SO.Set, shape.SK.Input, X.Unsorted, 0, 0, [])
    mask.free()
    picture.free()
    if marker.shape_get_rectangles(shape.SK.Input).rectangles:
        raise RuntimeError("Pointer marker would intercept desktop input")
    return marker


def position_pointer(session, action, clicking):
    screen = session.screen()
    root = screen.root
    bounds = root.get_geometry()
    current = root.query_pointer()
    start_x, start_y = current.root_x, current.root_y
    if clicking and not session.has_extension("XTEST"):
        raise RuntimeError("X11 does not support clicks")
    x, y = ((start_x, start_y) if clicking and set(action) == {"kind"}
            else point_for(action, bounds.width, bounds.height))

    marker = cursor_overlay(screen, clicking)
    steps = 0 if (start_x, start_y) == (x, y) else 24
    for step in range(steps + 1):
        progress = step / steps if steps else 1
        eased = progress * progress * (3 - 2 * progress)
        next_x = round(start_x + (x - start_x) * eased)
        next_y = round(start_y + (y - start_y) * eased)
        marker.configure(x=next_x - 1, y=next_y - 1, stack_mode=X.Above)
        if step == 0:
            marker.map()
        root.warp_pointer(next_x, next_y)
        session.flush()
        if step < steps:
            time.sleep(0.045)
    verified = root.query_pointer()
    if not verified.same_screen or (verified.root_x, verified.root_y) != (x, y):
        raise RuntimeError("Pointer did not arrive at the destination")
    if marker.get_attributes().map_state != X.IsViewable:
        raise RuntimeError("Pointer marker did not become visible")
    if clicking:
        click_pointer(session, root, x, y)
        current = root.query_pointer()
        if (current.root_x, current.root_y) != (x, y):
            raise RuntimeError("Pointer moved during the click")
    return {"ok": True, "x": x, "y": y}


def keep_marker(session, point):
    root = session.screen().root
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        time.sleep(0.075)
        current = root.query_pointer()
        if (current.root_x, current.root_y) != (point["x"], point["y"]):
            break


def capture_screen():
    with CAPTURE_LOCK:
        image = subprocess.run(
            ["/usr/bin/import", "-window", "root", "-resize", "800x500>",
             "-strip", "-quality", "68", "jpeg:-"],
            check=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=2.5,
        ).stdout
    if not image.startswith(b"\xff\xd8") or len(image) > 290_000:
        raise RuntimeError("Screen capture is missing or too large")
    return {"ok": True, "image": base64.b64encode(image).decode("ascii")}


def perform_action(session, action):
    if action == {"kind": "cloud-terminal"}:
        open_window(session, *APPS["terminal"])
    elif action == {"kind": "cloud-app", "app": "web-browser"}:
        open_browser(session)
    elif set(action) == {"kind", "app"} and action["kind"] == "cloud-app":
        open_window(session, *APPS[action["app"]])
    elif (set(action) == {"kind", "text"} and action["kind"] == "cloud-note"
          and isinstance(action["text"], str) and action["text"].strip()
          and len(action["text"].encode()) <= 16000 and "\0" not in action["text"]):
        open_window(session, "/usr/bin/xmessage", "CloudHand note", action["text"].encode())
    elif action.get("kind") in ("cloud-pointer", "cloud-click"):
        return position_pointer(session, action, clicking=action["kind"] == "cloud-click")
    elif action.get("kind") == "ocu-scratchpad":
        return ocu_scratchpad.perform(action)
    elif action.get("kind") == "cloud-calculate":
        return open_computer_use.calculate(action)
    else:
        raise ValueError("Invalid desktop action")
    return {"ok": True}


def send_reply(conn, reply):
    conn.sendall(json.dumps(reply, separators=(",", ":")).encode() + b"\n")


def read_request(conn, allowed_uid):
    conn.settimeout(3)
    _, uid, _ = struct.unpack("3i", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    if uid != allowed_uid:
        raise ValueError("Invalid peer")
    with conn.makefile("rb") as reader:
        line = reader.readline(50001)
    if len(line) > 50000 or not line.endswith(b"\n"):
        raise ValueError("Invalid request size")
    action = json.loads(line)
    if not isinstance(action, dict):
        raise ValueError("Invalid request")
    return action


def serve_connection(conn, allowed_uid, slots):
    session = None
    try:
        with conn:
            try:
                action = read_request(conn, allowed_uid)
                if action == {"kind": "screen"}:
                    send_reply(conn, capture_screen())
                    return
                if action == {"kind": "capabilities"}:
                    send_reply(conn, {
                        "ok": True, "openComputerUse": open_computer_use.available(),
                        "scratchpad": ocu_scratchpad.available(),
                    })
                    return
                # A capture can run during an action, but overlapping actions
                # must never issue conflicting instructions to the same display.
                if not ACTION_LOCK.acquire(blocking=False):
                    send_reply(conn, {"ok": False, "error": "desktop-busy"})
                    return
                try:
                    session = display.Display()
                    result = perform_action(session, action)
                    send_reply(conn, result)
                finally:
                    ACTION_LOCK.release()
            except OutsideScreen:
                send_reply(conn, {"ok": False, "error": "outside-screen"})
                return
            except (OSError, ValueError, TypeError, KeyError, RuntimeError, subprocess.SubprocessError,
                    error.XError, error.DisplayError):
                send_reply(conn, {"ok": False})
                return
        if "x" in result:
            keep_marker(session, result)
    except (OSError, error.ConnectionClosedError):
        pass
    finally:
        if session is not None:
            session.close()
        slots.release()


def main():
    allowed_uid = pwd.getpwnam("cloudhand").pw_uid
    os.environ.update(DISPLAY=":11", XAUTHORITY="/run/cloudhand-desktop/Xauthority")
    os.umask(0o007)
    with socket.socket(fileno=3) as listener, ThreadPoolExecutor(max_workers=8) as pool:
        slots = threading.BoundedSemaphore(8)
        while True:
            slots.acquire()
            conn, _ = listener.accept()
            pool.submit(serve_connection, conn, allowed_uid, slots)


if __name__ == "__main__":
    main()
