from pathlib import Path
from unittest import TestCase
from unittest.mock import Mock, patch
import json

from connector import ocu_notes


class NotesEngineTests(TestCase):
    def test_only_exact_window_match_is_clicked(self):
        engine = ocu_notes.NotesEngine(Path('test'))
        engine.rpc = Mock(side_effect=[
            {'content': [{'type': 'text', 'text': 'screenshot omitted'}]},
            {'content': [{'type': 'text', 'text': json.dumps({
                'matches': [{'role': 'AXButton', 'index': 100001,
                             'bounds': {'x': 10, 'y': 10, 'w': 20, 'h': 20}}],
                'window_id': 17, 'truncated': False,
            })}]},
            {'content': [{'type': 'text', 'text': 'ok'}]},
        ])
        engine.prepare_click(17, (20, 20))
        engine.click()
        observe, query, click = [call.args[1] for call in engine.rpc.call_args_list]
        self.assertFalse(observe['arguments']['include_screenshot'])
        self.assertEqual(query['arguments']['window_id'], 17)
        self.assertEqual(query['arguments']['text'], 'New Note')
        self.assertTrue(query['arguments']['exact'])
        self.assertEqual(click, {'name': 'click', 'arguments': {
            'app': 'com.apple.Notes', 'click_method': 'global',
            'element_index': '100001', 'click_count': 1, 'mouse_button': 'left',
        }})

    def test_all_unverified_queries_stop_before_click(self):
        engine = ocu_notes.NotesEngine(Path('test'))
        button = {'role': 'AXButton', 'index': 100001, 'bounds': {'x': 120, 'y': 10, 'w': 20, 'h': 20}}
        for window_id, truncated, matches in [(18, False, [button]), (17, True, [button]),
                                              (17, False, [button, button]), (17, False, [button])]:
            with self.subTest(window_id=window_id, truncated=truncated, matches=matches):
                engine.call = Mock(return_value=json.dumps({
                    'matches': matches, 'window_id': window_id, 'truncated': truncated,
                }))
                with self.assertRaisesRegex(ocu_notes.NotesError, 'verify') as error:
                    engine.prepare_click(17, (20, 20))
                self.assertEqual(error.exception.code, 'ocu-target')
                self.assertEqual([call.args[0] for call in engine.call.call_args_list], ['get_app_state', 'query'])

    def test_stale_target_is_pre_dispatch_but_unknown_failure_is_ambiguous(self):
        engine = ocu_notes.NotesEngine(Path('test'))
        engine.index = 100001
        engine.rpc = Mock(return_value={'isError': True, 'content': [
            {'type': 'text', 'text': 'Query target changed or its current position is unavailable; run query again'},
        ]})
        with self.assertRaises(ocu_notes.NotesError) as error:
            engine.click()
        self.assertEqual(error.exception.code, 'ocu-target')
        engine.rpc.return_value['content'][0]['text'] = 'Unrecognized failure'
        with self.assertRaises(ValueError):
            engine.click()
        self.assertEqual(engine.rpc.call_count, 2)

    def test_typed_title_uses_exact_notes_app_and_screenshotless_state(self):
        engine = ocu_notes.NotesEngine(Path('test'))
        engine.rpc = Mock(return_value={'content': [
            {'type': 'text', 'text': 'ok'}, {'type': 'text', 'text': 'screenshot omitted'},
        ]})
        engine.prepare_type()
        engine.type_title('Literal title')
        state, typed = [call.args[1] for call in engine.rpc.call_args_list]
        self.assertEqual(state['arguments']['app'], 'com.apple.Notes')
        self.assertFalse(state['arguments']['include_screenshot'])
        self.assertEqual(typed['arguments']['text'], 'Literal title')

    def test_unknown_response_images_are_rejected(self):
        engine = ocu_notes.NotesEngine(Path('test'))
        engine.rpc = Mock(return_value={'content': [{'type': 'image', 'data': 'screenshot'}]})
        with self.assertRaises(ValueError):
            engine.prepare_type()

    def test_installed_engine_requires_accessibility_only(self):
        with patch.object(ocu_notes, 'engine_cli', return_value=b'{"accessibilityTrusted":true,"screenCaptureGranted":false}'):
            ocu_notes.engine_access(Path('test'))

    def test_installed_engine_permission_failure_never_invokes_native_driver(self):
        with (patch.object(ocu_notes, 'installed_engine', return_value=Path('installed')),
              patch.object(ocu_notes, 'engine_cli', return_value=b'{"accessibilityTrusted":false}'),
              patch.object(ocu_notes, 'create_note') as create):
            with self.assertRaises(ocu_notes.NotesError) as error:
                ocu_notes.create_paired_note('Literal title')
            self.assertEqual(error.exception.code, 'ocu-permission')
            create.assert_not_called()

    def test_absent_install_routes_to_native(self):
        with (patch.object(ocu_notes, 'installed_engine', return_value=None),
              patch.object(ocu_notes, 'create_note') as native):
            self.assertEqual(ocu_notes.create_paired_note('Literal title'), 'native')
            native.assert_called_once_with('Literal title', None)

    def test_configured_action_failure_never_retries_native(self):
        with (patch.object(ocu_notes, 'installed_engine', return_value=Path('installed')),
              patch.object(ocu_notes, 'engine_access'),
              patch.object(ocu_notes, 'NotesEngine') as engine,
              patch.object(ocu_notes, 'create_note', side_effect=ocu_notes.NotesError('stage')) as create):
            with self.assertRaises(ocu_notes.NotesError):
                ocu_notes.create_paired_note('Literal title')
            create.assert_called_once_with('Literal title', None, driver=engine.return_value.__enter__.return_value)
