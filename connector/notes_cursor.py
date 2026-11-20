"""Create a single note through the visible macOS Notes interface."""
import ctypes as c
import json
import math
from pathlib import Path
import re
import subprocess
import sys
import time

NOTES = 'com.apple.Notes'
PERMISSION = 'Allow CloudHand (or its launcher) in System Settings → Privacy & Security → Accessibility, then relaunch it.'
DESKTOP = 'Wake and unlock the Mac desktop before approving a Notes action.'
FOCUS = 'CloudHand lost focus in Notes. Check Notes before trying again.'
UNVERIFIED = 'CloudHand could not verify a new note. Check Notes before trying again.'
POSTCLICK = 'The New Note button was clicked, but CloudHand could not verify the draft. Check Notes before trying again.'
TYPING = 'A blank Notes draft was verified, but CloudHand could not verify its requested title. Check Notes before trying again.'
BUSY = 'CloudHand is already using Notes. Wait for the current action to finish.'


class NotesError(Exception):
    def __init__(self, message, code='unverified'):
        super().__init__(message)
        self.code = code


def validate_title(title):
    try:
        length = len(title.encode('utf-8')) if isinstance(title, str) else -1
    except UnicodeEncodeError:
        length = -1
    if (length < 0 or length > 512 or title != title.strip() or
            re.search(r'[\x00-\x1f\x7f-\x9f\u2028\u2029]', title)):
        raise NotesError('Enter a single-line note title up to 512 UTF-8 bytes.', 'invalid-title')


class Point(c.Structure):
    _fields_ = [('x', c.c_double), ('y', c.c_double)]


class Size(c.Structure):
    _fields_ = [('width', c.c_double), ('height', c.c_double)]


class Rect(c.Structure):
    _fields_ = [('origin', Point), ('size', Size)]


class Range(c.Structure):
    _fields_ = [('location', c.c_long), ('length', c.c_long)]


def bind(library, name, output, *arguments):
    function = getattr(library, name)
    function.argtypes = arguments
    function.restype = output
    return function


class MacNotes:
    def __init__(self):
        if sys.platform != 'darwin':
            raise NotesError('Apple Notes requires a connected Mac.', 'unsupported-host')
        def framework(name):
            return c.CDLL(f'/System/Library/Frameworks/{name}.framework/{name}')

        ptr = c.c_void_p
        word = c.c_long
        self.cf = framework('CoreFoundation')
        graphics = framework('CoreGraphics')
        accessibility = framework('ApplicationServices')
        cocoa = framework('AppKit')
        objc = c.CDLL('/usr/lib/libobjc.A.dylib')
        self.release = bind(self.cf, 'CFRelease', None, ptr)
        self.equal = bind(self.cf, 'CFEqual', c.c_bool, ptr, ptr)
        self.string = bind(self.cf, 'CFStringCreateWithCString', ptr, ptr, c.c_char_p, c.c_uint32)
        self.copy_string = bind(self.cf, 'CFStringGetCString', c.c_bool, ptr, c.c_char_p, word, c.c_uint32)
        self.type_id = bind(self.cf, 'CFGetTypeID', c.c_ulong, ptr)
        self.string_type = bind(self.cf, 'CFStringGetTypeID', c.c_ulong)()
        self.number_type = bind(self.cf, 'CFNumberGetTypeID', c.c_ulong)()
        self.number_value = bind(self.cf, 'CFNumberGetValue', c.c_bool, ptr, c.c_int, ptr)
        self.item_count = bind(self.cf, 'CFArrayGetCount', word, ptr)
        self.item = bind(self.cf, 'CFArrayGetValueAtIndex', ptr, ptr, word)
        self.get_dict = bind(self.cf, 'CFDictionaryGetValue', ptr, ptr, ptr)
        self.get_bool = bind(self.cf, 'CFBooleanGetValue', c.c_bool, ptr)
        self.copy_session = bind(graphics, 'CGSessionCopyCurrentDictionary', ptr)
        self.display = bind(graphics, 'CGMainDisplayID', c.c_uint32)
        self.active = bind(graphics, 'CGDisplayIsActive', c.c_bool, c.c_uint32)
        self.asleep = bind(graphics, 'CGDisplayIsAsleep', c.c_bool, c.c_uint32)
        self.copy_windows = bind(graphics, 'CGWindowListCopyWindowInfo', ptr, c.c_uint32, c.c_uint32)
        self.rect_from_dict = bind(graphics, 'CGRectMakeWithDictionaryRepresentation', c.c_bool, ptr, c.POINTER(Rect))
        self.can_post = bind(graphics, 'CGPreflightPostEventAccess', c.c_bool)
        self.request_post = bind(graphics, 'CGRequestPostEventAccess', c.c_bool)
        self.trusted = bind(accessibility, 'AXIsProcessTrusted', c.c_bool)
        self.trusted_options = bind(accessibility, 'AXIsProcessTrustedWithOptions', c.c_bool, ptr)
        self.prompt_key = ptr.in_dll(accessibility, 'kAXTrustedCheckOptionPrompt')
        self.true = ptr.in_dll(self.cf, 'kCFBooleanTrue')
        self.make_dict = bind(self.cf, 'CFDictionaryCreate', ptr, ptr, c.POINTER(ptr), c.POINTER(ptr), word, ptr, ptr)
        self.ax_window_id = getattr(accessibility, '_AXUIElementGetWindow', None)
        if self.ax_window_id:
            self.ax_window_id.argtypes = (ptr, c.POINTER(c.c_uint32))
            self.ax_window_id.restype = c.c_int
        self.ax_application = bind(accessibility, 'AXUIElementCreateApplication', ptr, c.c_int)
        self.ax_global = bind(accessibility, 'AXUIElementCreateSystemWide', ptr)
        self.ax_timeout = bind(accessibility, 'AXUIElementSetMessagingTimeout', c.c_int, ptr, c.c_float)
        self.ax_copy = bind(accessibility, 'AXUIElementCopyAttributeValue', c.c_int, ptr, ptr, c.POINTER(ptr))
        self.ax_parameter = bind(accessibility, 'AXUIElementCopyParameterizedAttributeValue', c.c_int,
                                 ptr, ptr, ptr, c.POINTER(ptr))
        self.ax_count = bind(accessibility, 'AXUIElementGetAttributeValueCount', c.c_int, ptr, ptr, c.POINTER(word))
        self.ax_value = bind(accessibility, 'AXValueGetValue', c.c_bool, ptr, c.c_int, ptr)
        self.ax_new_value = bind(accessibility, 'AXValueCreate', ptr, c.c_int, ptr)
        self.ax_hit = bind(accessibility, 'AXUIElementCopyElementAtPosition', c.c_int, ptr, c.c_float, c.c_float, c.POINTER(ptr))
        self.current_event = bind(graphics, 'CGEventCreate', ptr, ptr)
        self.event_location = bind(graphics, 'CGEventGetLocation', Point, ptr)
        self.warp = bind(graphics, 'CGWarpMouseCursorPosition', c.c_int, Point)
        self.button_down = bind(graphics, 'CGEventSourceButtonState', c.c_bool, c.c_int, c.c_uint32)
        self.event_counter = bind(graphics, 'CGEventSourceCounterForEventType', c.c_uint32, c.c_int, c.c_uint32)
        self.flags = bind(graphics, 'CGEventSourceFlagsState', c.c_uint64, c.c_int)
        self.mouse_event = bind(graphics, 'CGEventCreateMouseEvent', ptr, ptr, c.c_uint32, Point, c.c_uint32)
        self.key_event = bind(graphics, 'CGEventCreateKeyboardEvent', ptr, ptr, c.c_uint16, c.c_bool)
        self.key_text = bind(graphics, 'CGEventKeyboardSetUnicodeString', None, ptr, c.c_ulong, c.c_char_p)
        self.event_flags = bind(graphics, 'CGEventSetFlags', None, ptr, c.c_uint64)
        self.event_field = bind(graphics, 'CGEventSetIntegerValueField', None, ptr, c.c_uint32, c.c_int64)
        self.post = bind(graphics, 'CGEventPost', None, c.c_uint32, ptr)
        self.post_to_pid = bind(graphics, 'CGEventPostToPid', None, c.c_int, ptr)
        self.get_class = bind(objc, 'objc_getClass', ptr, c.c_char_p)
        self.selector = bind(objc, 'sel_registerName', ptr, c.c_char_p)
        address = c.cast(objc.objc_msgSend, ptr).value
        self.object = c.CFUNCTYPE(ptr, ptr, ptr)(address)
        self.integer = c.CFUNCTYPE(c.c_int, ptr, ptr)(address)
        self.workspace = self.object(self.get_class(b'NSWorkspace'), self.selector(b'sharedWorkspace'))
        self.owned = []
        self.strings = {}

    def __enter__(self):
        return self

    def __exit__(self, *_):
        for pointer in reversed(self.owned):
            self.release(pointer)

    def keep(self, pointer):
        if pointer:
            self.owned.append(pointer)
        return pointer

    def key(self, name):
        if name not in self.strings:
            self.strings[name] = self.keep(self.string(None, name.encode(), 0x08000100))
        return self.strings[name]

    def text(self, value):
        if not value or self.type_id(value) != self.string_type:
            return None
        buffer = c.create_string_buffer(4096)
        if self.copy_string(value, buffer, len(buffer), 0x08000100):
            return buffer.value.decode()

    def permission(self, *, prompt=False, require_posting=True):
        session = self.keep(self.copy_session())
        active = session and self.get_dict(session, self.key('kCGSSessionOnConsoleKey'))
        locked = session and self.get_dict(session, self.key('CGSSessionScreenIsLocked'))
        display = self.display()
        if not active or not self.get_bool(active) or (locked and self.get_bool(locked)) or not self.active(display) or self.asleep(display):
            raise NotesError(DESKTOP, 'desktop-locked')
        trusted, posting = self.trusted(), self.can_post()
        if prompt and not trusted:
            options = self.keep(self.make_dict(None, c.byref(self.prompt_key), c.byref(self.true), 1, None, None))
            trusted = self.trusted_options(options)
        if prompt and trusted and require_posting and not posting:
            posting = self.request_post()
        if not trusted or (require_posting and not posting):
            raise NotesError(PERMISSION, 'permission')

    def foreground(self):
        app = self.object(self.workspace, self.selector(b'frontmostApplication'))
        if not app or self.text(self.object(app, self.selector(b'bundleIdentifier'))) != NOTES:
            return None
        return self.integer(app, self.selector(b'processIdentifier'))

    def attr(self, node, name):
        value = c.c_void_p()
        if node and self.ax_copy(node, self.key(name), c.byref(value)) == 0:
            return self.keep(value.value)

    def values(self, node, name):
        array = self.attr(node, name)
        return [self.item(array, i) for i in range(self.item_count(array))] if array else []

    def count(self, node, name):
        count = c.c_long()
        if self.ax_count(node, self.key(name), c.byref(count)) == 0:
            return count.value

    def is_same(self, first, second):
        return bool(first and second and self.equal(first, second))

    def ancestor(self, node, match):
        for _ in range(16):
            if not node:
                break
            if match(node):
                return node
            node = self.attr(node, 'AXParent')

    def walk(self, root, roles):
        stack = [root]
        for _ in range(160):
            if not stack:
                break
            node = stack.pop()
            role = self.text(self.attr(node, 'AXRole'))
            yield node, role
            if role in roles:
                stack.extend(reversed(self.values(node, 'AXChildren')))

    def toolbar_button(self, window):
        groups = {'AXWindow', 'AXToolbar', 'AXGroup'}
        for node, role in self.walk(window, groups):
            if role == 'AXButton' and self.ancestor(self.attr(node, 'AXParent'),
                    lambda parent: self.text(self.attr(parent, 'AXRole')) == 'AXToolbar'):
                labels = {self.text(self.attr(node, key)) for key in
                          ('AXIdentifier', 'AXTitle', 'AXDescription', 'AXHelp')}
                if any(label and label.lower() in {'new note', 'new note button', 'newnote'} for label in labels):
                    return node

    def note_list(self, window):
        groups = {'AXWindow', 'AXSplitGroup', 'AXGroup', 'AXScrollArea'}
        for node, role in self.walk(window, groups):
            if role in {'AXTable', 'AXOutline', 'AXList', 'AXCollection'}:
                identifier = self.text(self.attr(node, 'AXIdentifier')) or ''
                if identifier.startswith('ICMNoteList'):
                    return node

    def selected_note(self, table):
        selected = self.values(table, 'AXSelectedRows') or self.values(table, 'AXSelectedChildren')
        if len(selected) == 1:
            return selected[0]

    def button_center(self, button):
        position, size = Point(), Size()
        origin = self.attr(button, 'AXPosition')
        extent = self.attr(button, 'AXSize')
        if not origin or not extent or not self.ax_value(origin, 1, c.byref(position)) or not self.ax_value(extent, 2, c.byref(size)):
            raise NotesError('CloudHand could not locate the New Note button. Open a regular Notes window.', 'window')
        x, y = position.x + size.width / 2, position.y + size.height / 2
        if not all(map(math.isfinite, (x, y))) or size.width <= 0 or size.height <= 0:
            raise NotesError(FOCUS, 'window')
        return Point(x, y)

    def require_focus(self, pid, app, window):
        if self.foreground() != pid or not self.is_same(self.attr(app, 'AXFocusedWindow'), window):
            raise NotesError(FOCUS, 'window')

    def move(self, point):
        start = self.pointer()
        for step in range(1, 25):
            progress = step / 24
            eased = progress * progress * (3 - 2 * progress)
            position = Point(start.x + (point.x - start.x) * eased, start.y + (point.y - start.y) * eased)
            if self.warp(position) != 0:
                raise NotesError('macOS could not move the cursor to the New Note button.')
            time.sleep(0.016)
        self.require_pointer(point)

    def pointer(self):
        event = self.keep(self.current_event(None))
        if not event:
            raise NotesError(DESKTOP, 'desktop-locked')
        return self.event_location(event)

    def require_pointer(self, point):
        end = self.pointer()
        if abs(end.x - point.x) > 1 or abs(end.y - point.y) > 1:
            raise NotesError(FOCUS, 'window')

    def click(self, point):
        if self.button_down(0, 0) or self.flags(0) & 0x1e0000:
            raise NotesError('Release the mouse button and modifier keys before approving.')
        down = self.keep(self.mouse_event(None, 1, point, 0))
        up = self.keep(self.mouse_event(None, 2, point, 0))
        if not down or not up:
            raise NotesError(UNVERIFIED)
        down_count, up_count = self.event_counter(0, 1), self.event_counter(0, 2)
        for event in (down, up):
            self.event_flags(event, 0)
            self.event_field(event, 1, 1)
            self.post(0, event)
        for _ in range(15):
            if self.event_counter(0, 1) != down_count and self.event_counter(0, 2) != up_count:
                return
            time.sleep(0.01)
        raise NotesError(UNVERIFIED)

    def type_title(self, pid, title):
        utf16 = title.encode('utf-16-le')
        # One Unicode event per code point preserves supplementary characters, spacing, and punctuation.
        offset = 0
        for character in title:
            length = 2 if ord(character) <= 0xffff else 4
            text = utf16[offset:offset + length]
            offset += length
            down = self.keep(self.key_event(None, 0, True))
            up = self.keep(self.key_event(None, 0, False))
            if not down or not up:
                raise NotesError(UNVERIFIED)
            for event in (down, up):
                self.event_flags(event, 0)
                self.key_text(event, length // 2, text)
                self.post_to_pid(pid, event)

    def focused_editor(self, app, window):
        editor = self.attr(app, 'AXFocusedUIElement')
        if (self.text(self.attr(editor, 'AXRole')) == 'AXTextArea' and
                self.text(self.attr(editor, 'AXIdentifier')) == 'Note Body Text View' and
                self.is_same(self.attr(editor, 'AXWindow'), window)):
            return editor

    def character_count(self, editor):
        value = self.attr(editor, 'AXNumberOfCharacters')
        result = c.c_longlong()
        if value and self.type_id(value) == self.number_type and self.number_value(value, 4, c.byref(result)):
            return result.value

    def editor_text(self, editor, count):
        direct = self.text(self.attr(editor, 'AXValue'))
        if direct is not None:
            return direct
        bounds = self.keep(self.ax_new_value(4, c.byref(Range(0, count))))
        result = c.c_void_p()
        if bounds and self.ax_parameter(editor, self.key('AXStringForRange'), bounds, c.byref(result)) == 0:
            return self.text(self.keep(result.value))

    def editor_matches(self, editor, expected):
        count = self.character_count(editor)
        if count == 0:
            # The Notes editor exposes no AXValue at all while blank.
            return not expected
        expected_count = len(expected.encode('utf-16-le')) // 2
        if count in (expected_count, expected_count + 1):
            return self.editor_text(editor, count) in (expected, expected + '\n')
        return False

    def is_empty_draft(self, row, editor):
        if not row or not editor or self.character_count(editor) != 0:
            return False
        # A blank Notes editor on this Mac contains only an AXGroup with an empty AXUnknown.
        for node, role in self.walk(editor, {'AXTextArea', 'AXGroup'}):
            if role not in {'AXTextArea', 'AXGroup', 'AXUnknown'} or (role == 'AXUnknown' and self.count(node, 'AXChildren')):
                return False
        for node, role in self.walk(row, {'AXRow', 'AXCell', 'AXGroup'}):
            if role == 'AXStaticText':
                return self.text(self.attr(node, 'AXValue')) == 'New Note'
        return False

    def reused_empty_draft(self, known_draft, row, editor):
        return bool(known_draft and self.is_same(row, known_draft[0]) and
                    self.is_same(editor, known_draft[1]) and self.is_empty_draft(row, editor))

    def window_id(self, window):
        value = c.c_uint32()
        if self.ax_window_id and self.ax_window_id(window, c.byref(value)) == 0:
            return value.value

    def window_relative_point(self, window_id, point):
        if not window_id:
            return None
        windows = self.keep(self.copy_windows(1 << 3, window_id))
        if not windows or self.item_count(windows) != 1:
            return None
        bounds = self.get_dict(self.item(windows, 0), self.key('kCGWindowBounds'))
        rect = Rect()
        if not bounds or not self.rect_from_dict(bounds, c.byref(rect)):
            return None
        x, y = point.x - rect.origin.x, point.y - rect.origin.y
        if 0 <= x < rect.size.width and 0 <= y < rect.size.height:
            return (x, y)

    def create(self, title, before_action, driver=None):
        self.permission(require_posting=driver is None)
        before_action()
        try:
            subprocess.run(['/usr/bin/open', '-b', NOTES], check=True, timeout=3,
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except (OSError, subprocess.SubprocessError) as error:
            raise NotesError('CloudHand could not open Apple Notes on this Mac.') from error

        app = app_pid = window = button = None
        for _ in range(25):
            pid = self.foreground()
            if pid:
                if not app or app_pid != pid:
                    app = self.keep(self.ax_application(pid))
                    app_pid = pid
                    self.ax_timeout(app, 0.3)
                window = self.attr(app, 'AXFocusedWindow')
                button = self.toolbar_button(window) if window else None
                if button:
                    break
            time.sleep(0.08)
        if not button:
            raise NotesError('CloudHand could not find the New Note button. Open a regular Notes window and approve again.', 'window')

        global_ax = self.keep(self.ax_global())
        self.ax_timeout(global_ax, 0.3)
        point = self.button_center(button)
        before_action()
        self.require_focus(pid, app, window)
        self.move(point)
        table = self.note_list(window)
        previous_note = self.selected_note(table)
        previous_count = self.count(table, 'AXRows') if table else None
        previous_editor = self.focused_editor(app, window)
        known_draft = (previous_note, previous_editor) if self.is_empty_draft(previous_note, previous_editor) else None
        if driver:
            window_id = self.window_id(window)
            driver.prepare_click(window_id, self.window_relative_point(window_id, point))
        before_action()
        self.permission(require_posting=driver is None)
        self.require_focus(pid, app, window)
        target = c.c_void_p()
        if self.ax_hit(global_ax, point.x, point.y, c.byref(target)) != 0 or not self.ancestor(
                self.keep(target.value), lambda node: self.is_same(node, button)):
            raise NotesError('The Notes toolbar is covered or moved. Bring Notes forward and approve again.', 'window')
        self.require_pointer(point)
        before_action()
        try:
            if driver:
                driver.click()
            else:
                self.click(point)
            current_table, current_note, editor = self.find_draft(
                pid, app, window, table, previous_note, previous_count, known_draft)
        except NotesError as error:
            if error.code == 'ocu-target':
                raise
            raise NotesError(POSTCLICK, 'postclick-unverified') from error
        except Exception as error:
            raise NotesError(POSTCLICK, 'postclick-unverified') from error
        if not title:
            return
        try:
            if driver:
                driver.prepare_type()
            before_action()
            self.permission(require_posting=driver is None)
            self.require_focus(pid, app, window)
            if not self.same_draft(app, window, current_table, current_note, editor) or not self.editor_matches(editor, ''):
                raise NotesError(FOCUS, 'window')
            if driver:
                driver.type_title(title)
            else:
                self.type_title(pid, title)
            for _ in range(25):
                self.require_focus(pid, app, window)
                if not self.same_draft(app, window, current_table, current_note, editor):
                    raise NotesError(FOCUS, 'window')
                if self.editor_matches(editor, title):
                    return
                time.sleep(0.08)
            raise NotesError(UNVERIFIED)
        except Exception as error:
            raise NotesError(TYPING, 'typing-unverified') from error

    def same_draft(self, app, window, table, row, editor):
        return (self.is_same(self.focused_editor(app, window), editor) and
                self.is_same(self.selected_note(table), row))

    def find_draft(self, pid, app, window, table, previous_note, previous_count, known_draft):
        for attempt in range(25):
            self.require_focus(pid, app, window)
            editor = self.focused_editor(app, window)
            if editor:
                current_table = self.note_list(window)
                current_note = self.selected_note(current_table)
                current_count = self.count(current_table, 'AXRows') if current_table else None
                added_row = self.is_same(current_table, table) and previous_count is not None and current_count is not None and current_count > previous_count
                new_row = current_note and (added_row or not self.is_same(current_note, previous_note))
                if new_row and self.is_empty_draft(current_note, editor):
                    return current_table, current_note, editor
                # Notes can retain the active, unsaved draft when its New Note button is clicked again.
                if attempt >= 4 and self.is_same(current_table, table) and self.reused_empty_draft(known_draft, current_note, editor):
                    return current_table, current_note, editor
            time.sleep(0.08)
        raise NotesError(UNVERIFIED)


def check_access():
    with MacNotes() as mac:
        mac.permission()


def request_access():
    with MacNotes() as mac:
        mac.permission(prompt=True)


def create_note(title, before_action=None, *, driver=None):
    validate_title(title)
    if sys.platform != 'darwin':
        raise NotesError('Apple Notes requires a connected Mac.', 'unsupported-host')
    import fcntl
    directory = Path.home() / 'Library' / 'Application Support' / 'CloudHand'
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (directory / 'notes-cursor.lock').open('a') as lock, MacNotes() as mac:
        try:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise NotesError(BUSY, 'busy') from error
        mac.create(title, before_action or (lambda: None), driver)


if __name__ == '__main__':
    # Import this module under its normal name so the adapter shares its NotesError.
    sys.modules['notes_cursor'] = sys.modules[__name__]
    from ocu_notes import check_paired_access, create_paired_note

    try:
        result = {'ok': True}
        if sys.argv[1:] == ['check']:
            check_paired_access()
        elif sys.argv[1:] == ['request-access']:
            check_paired_access(prompt=True)
        elif sys.argv[1:] == ['create']:
            payload = json.loads(sys.stdin.buffer.read(4097))
            result['engine'] = create_paired_note(payload['title'])
        else:
            raise NotesError('Invalid Notes action.')
        print(json.dumps(result))
    except NotesError as error:
        print(json.dumps({'ok': False, 'error': str(error), 'code': error.code}))
    except Exception:
        print(json.dumps({'ok': False, 'error': UNVERIFIED}))
