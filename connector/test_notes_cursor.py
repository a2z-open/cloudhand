from unittest import TestCase
from unittest.mock import Mock

from connector.notes_cursor import MacNotes


class NotesEditorTests(TestCase):
    def test_blank_editor_uses_character_count_when_ax_value_is_missing(self):
        mac = Mock(spec=MacNotes)
        mac.character_count.return_value = 0
        mac.editor_text.return_value = None
        self.assertTrue(MacNotes.editor_matches(mac, 'new editor', ''))
        mac.editor_text.assert_not_called()

    def test_waits_for_exact_title_and_checks_only_a_matching_size(self):
        mac = Mock(spec=MacNotes)
        mac.character_count.return_value = 100
        self.assertFalse(MacNotes.editor_matches(mac, 'new editor', 'the title'))
        mac.editor_text.assert_not_called()
        mac.character_count.return_value = 10
        mac.editor_text.return_value = 'the title\n'
        self.assertTrue(MacNotes.editor_matches(mac, 'new editor', 'the title'))
        mac.editor_text.assert_called_once_with('new editor', 10)

    def test_row_reuse_requires_the_known_blank_draft_and_same_editor(self):
        mac = Mock(spec=MacNotes)
        mac.is_same.side_effect = lambda first, second: first == second
        mac.is_empty_draft.return_value = True
        self.assertTrue(MacNotes.reused_empty_draft(mac, ('row', 'editor'), 'row', 'editor'))
        self.assertFalse(MacNotes.reused_empty_draft(mac, ('row', 'editor'), 'row', 'changed'))
        self.assertFalse(MacNotes.reused_empty_draft(mac, None, 'row', 'editor'))
        mac.is_empty_draft.return_value = False
        self.assertFalse(MacNotes.reused_empty_draft(mac, ('row', 'editor'), 'row', 'editor'))
