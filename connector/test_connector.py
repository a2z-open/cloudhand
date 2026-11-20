import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
from uuid import UUID

from connector import connector as inbox
from connector.power import PowerStatus


class InboxTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = temporary.name
        self.directory = inbox.prepare_state(Path(root) / "state")
        self.folder = Path(root) / "reports"
        self.folder.mkdir()
        self.config = {
            "origin": "https://cloud.example", "deviceId": "device-1", "token": "test-token",
            "folder": str(self.folder.resolve()), "folderId": inbox.folder_identity(self.folder),
            "openEditor": True, "thermalGate": False,
        }
        self.job = {"id": "job-1", "lease": "lease-1", "filename": "Summary.txt", "text": "Todo café\n",
                    "openEditor": True}
        self.poll_started_ms = inbox.time.time_ns() // 1_000_000
        self.desktop_job = {"kind": "desktopAction", "id": "action-1", "action": "open-calculator",
                            "lease": "lease-1", "expiresAtMs": self.poll_started_ms + 60_000}

    def deliver(self, **overrides):
        with inbox.Receipts(self.directory) as receipts:
            receipts.deliver(self.config, {**self.job, **overrides})

    @patch.object(inbox, "open_report")
    def test_utf8_and_replay_with_fresh_lease(self, open_report):
        self.deliver()
        self.deliver(lease="rotated")
        self.assertEqual((self.folder / "Summary.txt").read_bytes(), "Todo café\n".encode())
        self.assertEqual([path.name for path in self.folder.iterdir()], ["Summary.txt"])
        open_report.assert_called_once_with(self.folder.resolve() / "Summary.txt")
        with self.assertRaisesRegex(inbox.DeliveryError, "job_conflict"):
            self.deliver(text="Changed report")

    @patch.object(inbox, "open_report")
    def test_existing_files_and_symlinks_are_untouched(self, open_report):
        existing = self.folder / "Summary.txt"
        existing.write_text("Personal notes", encoding="utf-8")
        with self.assertRaisesRegex(inbox.DeliveryError, "filename_already_exists"):
            self.deliver()
        self.assertEqual(existing.read_text(encoding="utf-8"), "Personal notes")
        existing.unlink()
        target = self.directory / "personal.txt"
        target.write_text("Private", encoding="utf-8")
        try:
            existing.symlink_to(target)
        except OSError:
            self.skipTest("This account cannot create symlinks")
        with self.assertRaisesRegex(inbox.DeliveryError, "filename_already_exists"):
            self.deliver()
        self.assertTrue(existing.is_symlink())
        self.assertEqual(target.read_text(encoding="utf-8"), "Private")
        open_report.assert_not_called()
        existing.unlink()
        self.deliver()
        open_report.assert_called_once()

    def test_invalid_filenames(self):
        for name in ("../escape.txt", "escape/another.txt", "C:drive.txt", "C:\\tmp.txt",
                     "file.txt:ads", "CON.txt", "aux .txt", "a.exe", "report.txt ", "-option.txt"):
            with self.subTest(name=name), self.assertRaisesRegex(inbox.DeliveryError, "invalid_report"):
                self.deliver(filename=name)
        self.assertEqual(list(self.folder.iterdir()), [])

    @patch.object(inbox, "open_report")
    def test_local_editor_preference_wins(self, open_report):
        self.config["openEditor"] = False
        self.deliver()
        self.assertTrue((self.folder / "Summary.txt").is_file())
        open_report.assert_not_called()

    def test_replaced_folder_is_refused(self):
        self.folder.rename(self.folder.with_name("old-reports"))
        self.folder.mkdir()
        with self.assertRaisesRegex(inbox.DeliveryError, "approved_folder_unavailable"):
            self.deliver()
        self.assertEqual(list(self.folder.iterdir()), [])

    @patch.object(inbox, "open_report")
    def test_ack_transport_failure_replays_without_reopening(self, open_report):
        with patch.object(inbox, "load_pairing", return_value=self.config), patch.object(inbox, "Cloud") as cloud:
            cloud.return_value.call.side_effect = [
                {"job": self.job}, OSError("network down"),
                {"job": {**self.job, "lease": "lease-2"}}, {"ok": True},
            ]
            with self.assertRaises(OSError):
                inbox.poll_once(self.directory)
            self.assertEqual(inbox.poll_once(self.directory), "saved")
            cloud.return_value.call.assert_called_with("ack", id="job-1", lease="lease-2", outcome="saved")
        open_report.assert_called_once()

    @patch.object(inbox, "open_report")
    def test_new_file_receipt_recovers_if_interrupted_before_commit(self, open_report):
        original_link = inbox.Folder.link

        def interrupt_after_link(folder, stage, name):
            original_link(folder, stage, name)
            raise KeyboardInterrupt

        with patch.object(inbox.Folder, "link", interrupt_after_link), self.assertRaises(KeyboardInterrupt):
            self.deliver()
        self.assertTrue((self.folder / "Summary.txt").is_file())
        open_report.assert_not_called()
        self.deliver(lease="lease-2")
        self.assertEqual([path.name for path in self.folder.iterdir()], ["Summary.txt"])
        open_report.assert_called_once()

    @patch.object(inbox, "Cloud")
    @patch.object(inbox, "read_power_status")
    def test_safety_gate_checks_again_after_poll(self, power, cloud):
        self.config["thermalGate"] = True
        power.side_effect = [PowerStatus("ac", "nominal"), PowerStatus("battery", "nominal")]
        cloud.return_value.call.return_value = {"job": self.job}
        with patch.object(inbox, "load_pairing", return_value=self.config):
            self.assertEqual(inbox.poll_once(self.directory), "deferred")
        cloud.return_value.call.assert_called_once_with("poll")
        self.assertEqual(list(self.folder.iterdir()), [])

    @patch.object(inbox, "Cloud")
    def test_pause_skips_network(self, cloud):
        inbox.atomic_json(self.directory / "paused", {})
        self.assertEqual(inbox.poll_once(self.directory), "paused")
        cloud.assert_not_called()

    @patch.object(inbox, "Cloud")
    def test_pair_sends_folder_label_without_path(self, cloud):
        cloud.return_value.call.return_value = {"deviceId": "device-1", "token": "test-token"}
        inbox.pair(self.directory, self.config["origin"], "code", self.folder, "My Mac", False, False)
        cloud.return_value.call.assert_called_once_with(
            "exchange", code="code", name="My Mac", folderLabel="reports", openEditor=False
        )
        self.assertEqual(inbox.load_pairing(self.directory)["token"], "test-token")

    @patch.object(inbox, "Cloud")
    def test_share_uploads_only_explicit_file_and_basename(self, cloud):
        selected = self.folder / "Selected.txt"
        other = self.folder / "Private.txt"
        selected.write_bytes("Déjà vu\n".encode("utf-8"))
        other.write_text("Private", encoding="utf-8")
        cloud.return_value.call.return_value = {"ok": True}
        with patch.object(inbox, "load_pairing", return_value=self.config):
            self.assertTrue(inbox.share(self.directory, selected, confirmed=True))
        cloud.assert_called_once_with(self.config["origin"], "test-token")
        args, fields = cloud.return_value.call.call_args
        self.assertEqual(args, ("share",))
        self.assertEqual(UUID(fields.pop("id")).version, 4)
        self.assertEqual(fields, {"name": "Selected.txt", "text": "Déjà vu\n"})
        cloud.return_value.call.assert_called_once()

    @patch.object(inbox, "Cloud")
    def test_share_requires_local_confirmation_before_file_read(self, cloud):
        factory = "MacDialogs" if inbox.MAC else "TkDialogs"
        path = self.folder / "Selected.txt"
        with (
            patch.object(inbox, "load_pairing", return_value=self.config),
            patch.object(inbox, factory) as dialogs,
            patch.object(inbox, "read_shared_file") as read_file,
        ):
            dialogs.return_value.file.return_value = str(path)
            dialogs.return_value.confirm.return_value = False
            self.assertFalse(inbox.share(self.directory, None, confirmed=False))
            prompt, = dialogs.return_value.confirm.call_args.args
            self.assertIn("Selected.txt", prompt)
            self.assertIn("https://cloud.example", prompt)
            self.assertIn("6,000 UTF-8 bytes", prompt)
            self.assertNotIn(str(self.folder), prompt)
            read_file.assert_not_called()
        cloud.assert_not_called()

    @patch.object(inbox, "Cloud")
    def test_invalid_file_content_is_rejected_before_upload(self, cloud):
        path = self.folder / "Selected.txt"
        with patch.object(inbox, "load_pairing", return_value=self.config):
            for data in (b"", b" \t\n", b"\xff", b"hello\0world", ("é" * 3001).encode("utf-8")):
                with self.subTest(length=len(data)):
                    path.write_bytes(data)
                    with self.assertRaises(inbox.ConnectorError):
                        inbox.share(self.directory, path, confirmed=True)
        cloud.assert_not_called()

    def test_shared_file_cannot_be_a_symlink(self):
        target = self.folder / "Private.txt"
        target.write_text("Private", encoding="utf-8")
        path = self.folder / "Selected.txt"
        try:
            path.symlink_to(target)
        except OSError:
            self.skipTest("This account cannot create symlinks")
        with self.assertRaisesRegex(inbox.ConnectorError, "regular"):
            inbox.read_shared_file(path)

    @patch.object(inbox, "Cloud")
    def test_desktop_permission_is_sent_only_when_locally_granted(self, cloud):
        cloud.return_value.call.return_value = {"deviceId": "device-1", "token": "test-token"}
        inbox.pair(self.directory, self.config["origin"], "code", self.folder, "My Mac", False, False, True)
        self.assertIs(cloud.return_value.call.call_args.kwargs["desktopActions"], True)
        self.assertIs(inbox.load_pairing(self.directory)["desktopActions"], True)

    @patch.object(inbox, "Cloud")
    def test_notes_permission_can_be_granted_on_mac_without_other_desktop_actions(self, cloud):
        args = (self.directory, self.config["origin"], "code", self.folder, "My Mac", False, False)
        with patch.object(inbox, "MAC", False):
            with self.assertRaisesRegex(inbox.ConnectorError, "only on macOS"):
                inbox.pair(*args, notes_actions=True)
        cloud.assert_not_called()
        cloud.return_value.call.return_value = {"deviceId": "device-1", "token": "test-token"}
        with patch.object(inbox, "MAC", True):
            inbox.pair(*args, notes_actions=True)
            self.assertIs(cloud.return_value.call.call_args.kwargs["notesActions"], True)
            self.assertEqual(cloud.return_value.call.call_args.kwargs["platform"], "macos")
            self.assertNotIn("desktopActions", cloud.return_value.call.call_args.kwargs)
            cloud.return_value.call.return_value = {"job": None}
            self.assertEqual(inbox.poll_once(self.directory), "idle")
            cloud.return_value.call.assert_called_with("poll", desktopActionProtocol=2)

    @patch.object(inbox, "perform_desktop_action")
    def test_desktop_permission_and_action_allowlist(self, action):
        with inbox.Receipts(self.directory) as receipts:
            with self.assertRaisesRegex(inbox.DeliveryError, "desktop_action_not_approved"):
                receipts.desktop(self.config, self.desktop_job, self.poll_started_ms)
            self.config["desktopActions"] = True
            for invalid in ("/usr/bin/open", "open-editor --args", "type-text", ["center-pointer"]):
                with self.subTest(action=invalid), self.assertRaisesRegex(inbox.DeliveryError, "invalid_desktop_action"):
                    receipts.desktop(self.config, {**self.desktop_job, "action": invalid}, self.poll_started_ms)
        action.assert_not_called()

    @patch.object(inbox, "perform_desktop_action")
    def test_desktop_requires_a_valid_unexpired_lease(self, action):
        self.config["desktopActions"] = True
        with inbox.Receipts(self.directory) as receipts:
            for invalid in (None, True, str(self.desktop_job["expiresAtMs"])):
                with self.subTest(expiry=invalid), self.assertRaisesRegex(inbox.DeliveryError, "invalid_desktop_deadline"):
                    receipts.desktop(self.config, {**self.desktop_job, "expiresAtMs": invalid}, self.poll_started_ms)
            # A laptop can wake after a deadline even when its connection is still usable.
            with patch.object(inbox.time, "time_ns", return_value=self.desktop_job["expiresAtMs"] * 1_000_000):
                with self.assertRaisesRegex(inbox.DeliveryError, "desktop_action_expired"):
                    receipts.desktop(self.config, self.desktop_job, self.poll_started_ms)
            # A server clock ahead of the laptop does not extend the local poll window.
            with patch.object(inbox.time, "time_ns", return_value=(self.poll_started_ms + 90_000) * 1_000_000):
                with self.assertRaisesRegex(inbox.DeliveryError, "desktop_action_expired"):
                    receipts.desktop(self.config, {**self.desktop_job, "expiresAtMs": self.poll_started_ms + 600_000},
                                     self.poll_started_ms)
        action.assert_not_called()

    def test_sleep_during_desktop_session_check_prevents_launch(self):
        self.config["desktopActions"] = True
        before_ns = self.poll_started_ms * 1_000_000
        after_ns = self.desktop_job["expiresAtMs"] * 1_000_000
        with (
            patch.object(inbox, "MAC", True), patch.object(inbox, "WINDOWS", False),
            patch.object(inbox, "require_mac_desktop") as session,
            patch.object(inbox.subprocess, "run") as launch,
            patch.object(inbox.time, "time_ns", side_effect=[before_ns, after_ns]),
            inbox.Receipts(self.directory) as receipts,
        ):
            with self.assertRaisesRegex(inbox.DeliveryError, "desktop_action_expired"):
                receipts.desktop(self.config, self.desktop_job, self.poll_started_ms)
        session.assert_called_once_with()
        launch.assert_not_called()

    def test_expired_pointer_action_never_calls_either_platform(self):
        expired_ms = self.poll_started_ms - 1
        with patch.object(inbox, "MAC", True), patch.object(inbox, "require_mac_desktop") as mac:
            mac.return_value.CGDisplayBounds.return_value = inbox.Rect(inbox.Point(0, 0), inbox.Size(1200, 800))
            with self.assertRaisesRegex(inbox.DeliveryError, "desktop_action_expired"):
                inbox.perform_desktop_action("center-pointer", expired_ms)
            mac.return_value.CGWarpMouseCursorPosition.assert_not_called()
        with (
            patch.object(inbox, "MAC", False), patch.object(inbox, "WINDOWS", True),
            patch.object(inbox, "require_windows_desktop") as windows,
        ):
            windows.return_value.GetSystemMetrics.return_value = 1200
            with self.assertRaisesRegex(inbox.DeliveryError, "desktop_action_expired"):
                inbox.perform_desktop_action("center-pointer", expired_ms)
            windows.return_value.SetCursorPos.assert_not_called()

    @patch.object(inbox, "perform_desktop_action")
    def test_desktop_action_recovers_lost_ack_without_repeat(self, action):
        self.config["desktopActions"] = True
        job = self.desktop_job
        with patch.object(inbox, "load_pairing", return_value=self.config), patch.object(inbox, "Cloud") as cloud:
            cloud.return_value.call.side_effect = [
                {"job": job}, OSError("network down"), {"job": {**job, "lease": "lease-2"}}, {"ok": True},
            ]
            with self.assertRaises(OSError):
                inbox.poll_once(self.directory)
            self.assertEqual(inbox.poll_once(self.directory), "done")
            cloud.return_value.call.assert_any_call("poll", desktopActionProtocol=1)
            cloud.return_value.call.assert_called_with("ack", id="action-1", lease="lease-2", outcome="done")
        action.assert_called_once_with("open-calculator", job["expiresAtMs"])

    @patch.object(inbox, "perform_desktop_action")
    def test_notes_permission_and_receipt_bind_to_the_mac_and_title(self, action):
        action.return_value = "ocu"
        job = {**self.desktop_job, "action": "create-note", "title": "this is agi"}
        self.config["desktopActions"] = True
        with patch.object(inbox, "MAC", True), inbox.Receipts(self.directory) as receipts:
            with self.assertRaisesRegex(inbox.DeliveryError, "desktop_action_not_approved"):
                receipts.desktop(self.config, job, self.poll_started_ms)
            self.config["notesActions"] = True
            for title in (None, "injected\ntext", "🙂" * 129):
                with self.assertRaisesRegex(inbox.DeliveryError, "invalid_note_title"):
                    receipts.desktop(self.config, {**job, "title": title}, self.poll_started_ms)
            self.assertEqual(receipts.desktop(self.config, job, self.poll_started_ms), "ocu")
            self.assertEqual(receipts.desktop(self.config, {**job, "lease": "lease-2"}, self.poll_started_ms), "ocu")
            with self.assertRaisesRegex(inbox.DeliveryError, "job_conflict"):
                receipts.desktop(self.config, {**job, "title": "replacement"}, self.poll_started_ms)
        with patch.object(inbox, "MAC", False), inbox.Receipts(self.directory) as receipts:
            with self.assertRaisesRegex(inbox.DeliveryError, "desktop_action_not_approved"):
                receipts.desktop(self.config, job, self.poll_started_ms)
        action.assert_called_once_with("create-note", job["expiresAtMs"], "this is agi")

    @patch.object(inbox, "create_paired_note")
    def test_notes_helper_checks_lease_before_gui_mutation(self, create):
        def check_expired(_title, before_action):
            before_action()

        create.side_effect = check_expired
        with patch.object(inbox, "MAC", True), patch.object(inbox, "require_mac_desktop"):
            with self.assertRaisesRegex(inbox.DeliveryError, "desktop_action_expired"):
                inbox.perform_desktop_action("create-note", self.poll_started_ms - 1, "test title")

    @patch.object(inbox, "create_paired_note", side_effect=inbox.NotesError("Permission detail", "ocu-permission"))
    def test_notes_driver_preflight_failure_is_reported_and_never_retried(self, create):
        job = {**self.desktop_job, "action": "create-note", "title": "title"}
        self.config["notesActions"] = True
        with patch.object(inbox, "MAC", True), patch.object(inbox, "require_mac_desktop"):
            with inbox.Receipts(self.directory) as receipts:
                for attempt in (job, {**job, "lease": "lease-2"}):
                    with self.assertRaisesRegex(inbox.DeliveryError, "notes_ocu-permission"):
                        receipts.desktop(self.config, attempt, self.poll_started_ms)
        create.assert_called_once()

    @patch.object(inbox, "perform_desktop_action", side_effect=KeyboardInterrupt)
    def test_interrupted_desktop_action_cannot_repeat(self, action):
        self.config["desktopActions"] = True
        job = {**self.desktop_job, "action": "center-pointer"}
        with inbox.Receipts(self.directory) as receipts:
            with self.assertRaises(KeyboardInterrupt):
                receipts.desktop(self.config, job, self.poll_started_ms)
        with inbox.Receipts(self.directory) as receipts:
            with self.assertRaisesRegex(inbox.DeliveryError, "desktop_action_unconfirmed"):
                receipts.desktop(self.config, job, self.poll_started_ms)
        action.assert_called_once_with("center-pointer", job["expiresAtMs"])


class TransportTest(unittest.TestCase):
    def test_https_origin_only(self):
        for url in ("http://cloud.example", "https://u@cloud.example", "https://cloud.example/other",
                    "https://cloud.example?debug=1", "https://cloud.example:bad"):
            with self.subTest(url=url), self.assertRaises(inbox.ConnectorError):
                inbox.checked_origin(url)
        self.assertEqual(inbox.checked_origin("https://CLOUD.example:8443/"), "https://cloud.example:8443")

    @patch("connector.connector.http.client.HTTPSConnection")
    def test_no_redirect_and_device_token_only_on_device_endpoint(self, https):
        connection = https.return_value
        connection.getresponse.return_value = Mock(status=302)
        with self.assertRaises(inbox.RemoteError):
            inbox.Cloud("https://cloud.example", "device-token").call("poll")
        https.assert_called_once()
        args, kwargs = https.call_args
        self.assertEqual(args, ("cloud.example", None))
        self.assertTrue(kwargs["context"].check_hostname)
        args, _ = connection.request.call_args
        self.assertEqual(args[:2], ("POST", "/device/v1"))
        self.assertEqual(json.loads(args[2]), {"op": "poll"})
        self.assertEqual(args[3]["X-CloudHand-Device"], "device-token")
        connection.request.assert_called_once()
        connection.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
