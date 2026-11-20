"""Use the pinned local Open Computer Use app for the one approved Notes action."""
import json
import math
import os
from pathlib import Path
import select
import subprocess
import time

if __package__:
    from .notes_cursor import NOTES, MacNotes, NotesError, check_access, create_note, request_access, validate_title
else:
    from notes_cursor import NOTES, MacNotes, NotesError, check_access, create_note, request_access, validate_title

VERSION = '1.1.5'
UNAVAILABLE = 'Open Computer Use could not start. Check the CloudHand Mac setup before trying again.'
PERMISSION = 'Allow Open Computer Use in System Settings → Privacy & Security → Accessibility, then try again.'
TARGET = 'Open Computer Use could not verify the New Note button in the active Notes window.'
MAX_REPLY = 65536


def installed_engine():
    app = Path.home() / 'Library/Application Support/CloudHand/Open Computer Use' / VERSION / 'Open Computer Use.app'
    if not os.path.lexists(app):
        return None
    binary = app / 'Contents/MacOS/OpenComputerUse'
    if not binary.is_file() or not os.access(binary, os.X_OK):
        raise NotesError(UNAVAILABLE, 'ocu-unavailable')
    return binary


def engine_environment():
    env = {key: value for key, value in os.environ.items() if not key.startswith('OPEN_COMPUTER_USE_')}
    env['OPEN_COMPUTER_USE_AGENT_SOCKET_NAMESPACE'] = f'cloudhand-ocu-{VERSION}'
    env['OPEN_COMPUTER_USE_ACTION_READ_BACK'] = '0'
    env['OPEN_COMPUTER_USE_ALLOW_GLOBAL_POINTER_FALLBACKS'] = '1'
    return env


def engine_cli(binary, *arguments):
    try:
        return subprocess.run([str(binary), *arguments], check=True, timeout=4,
                              env=engine_environment(), stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL).stdout
    except (OSError, subprocess.SubprocessError) as error:
        raise NotesError(UNAVAILABLE, 'ocu-unavailable') from error


def engine_access(binary, prompt=False):
    try:
        diagnostics = json.loads(engine_cli(binary, 'doctor', '--json'))
        trusted = diagnostics['accessibilityTrusted']
        if type(trusted) is not bool:
            raise ValueError
    except (ValueError, TypeError, KeyError) as error:
        raise NotesError(UNAVAILABLE, 'ocu-unavailable') from error
    if not trusted:
        if prompt:
            engine_cli(binary)
        raise NotesError(PERMISSION, 'ocu-permission')


class NotesEngine:
    def __init__(self, binary):
        self.binary = binary
        self.process = None
        self.buffer = bytearray()
        self.sequence = 0
        self.index = None

    def __enter__(self):
        try:
            self.process = subprocess.Popen([str(self.binary), 'mcp'], env=engine_environment(),
                                            stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                            stderr=subprocess.DEVNULL, bufsize=0)
            info = self.rpc('initialize', {
                'protocolVersion': '2024-11-05', 'capabilities': {},
                'clientInfo': {'name': 'CloudHand', 'version': '1'},
            })['serverInfo']
            if info['name'] != 'open-computer-use' or info['version'] != VERSION:
                raise ValueError
            self.send({'method': 'notifications/initialized'})
        except (OSError, ValueError, KeyError, TypeError) as error:
            self.__exit__()
            raise NotesError(UNAVAILABLE, 'ocu-unavailable') from error
        return self

    def __exit__(self, *_):
        if not self.process:
            return
        self.process.stdin.close()
        try:
            self.process.wait(timeout=0.2)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        finally:
            self.process.stdout.close()

    def send(self, request):
        payload = (json.dumps({'jsonrpc': '2.0', **request}) + '\n').encode()
        if self.process.stdin.write(payload) != len(payload):
            raise OSError('Incomplete OCU message')

    def rpc(self, method, params):
        self.sequence += 1
        self.send({'id': self.sequence, 'method': method, 'params': params})
        deadline = time.monotonic() + 4
        while time.monotonic() < deadline:
            end = self.buffer.find(b'\n')
            if end == -1:
                if len(self.buffer) >= MAX_REPLY:
                    break
                fd = self.process.stdout.fileno()
                if not select.select([fd], [], [], max(0, deadline - time.monotonic()))[0]:
                    break
                chunk = os.read(fd, min(4096, MAX_REPLY - len(self.buffer)))
                if not chunk:
                    break
                self.buffer.extend(chunk)
                continue
            reply = json.loads(self.buffer[:end])
            del self.buffer[:end + 1]
            if reply.get('id') == self.sequence:
                return reply['result']
        raise ValueError('Open Computer Use did not return a valid response')

    def call(self, name, **arguments):
        result = self.rpc('tools/call', {'name': name, 'arguments': {'app': NOTES, **arguments}})
        contents = result['content']
        if not contents or any(item['type'] != 'text' for item in contents):
            raise ValueError('Unexpected Open Computer Use result')
        message = contents[0]['text']
        if result.get('isError'):
            if name == 'click' and message.startswith(('Query index ', 'Query target ')):
                # These pinned errors are raised during target resolution, before posting input.
                raise NotesError(TARGET, 'ocu-target')
            raise ValueError('Open Computer Use rejected the operation')
        return message

    def prepare_click(self, window_id, point):
        try:
            if not window_id or point is None:
                raise ValueError
            self.prepare_type()
            data = json.loads(self.call('query', role='AXButton', text='New Note', exact=True,
                                        limit=2, max_nodes=3000, window_id=window_id))
            (button,) = data['matches']
            if (data['window_id'] != window_id or data['truncated'] or button['role'] != 'AXButton'
                    or type(button['index']) is not int or button['index'] < 1):
                raise ValueError
            bounds = button['bounds']
            coordinates = [bounds[key] for key in ('x', 'y', 'w', 'h')]
            if not all(type(value) in (int, float) and math.isfinite(value) for value in coordinates):
                raise ValueError
            x, y, width, height = coordinates
            if width <= 0 or height <= 0 or math.dist(point, (x + width / 2, y + height / 2)) > 2:
                raise ValueError
            self.index = button['index']
        except (OSError, ValueError, KeyError, TypeError) as error:
            raise NotesError(TARGET, 'ocu-target') from error

    def click(self):
        # Use the physical toolbar event path after independently matching the exact button geometry.
        reply = self.call('click', element_index=str(self.index), click_method='global',
                          click_count=1, mouse_button='left')
        if reply != 'ok':
            raise ValueError('Open Computer Use did not acknowledge the click')

    def prepare_type(self):
        # Prime the focused editor state without screenshots or a full accessibility tree.
        self.call('get_app_state', include_ax=True, include_screenshot=False,
                  max_tree_nodes=1, max_tree_depth=1, text_limit=1, window_placement='keep')

    def type_title(self, title):
        self.call('type_text', text=title, key_method='auto')


def check_paired_access(prompt=False):
    binary = installed_engine()
    if binary is None:
        (request_access if prompt else check_access)()
        return
    engine_access(binary, prompt)
    with MacNotes() as mac:
        mac.permission(prompt=prompt, require_posting=False)


def create_paired_note(title, before_action=None):
    validate_title(title)
    binary = installed_engine()
    if binary is None:
        create_note(title, before_action)
        return 'native'
    engine_access(binary)
    with NotesEngine(binary) as engine:
        create_note(title, before_action, driver=engine)
    return 'ocu'
