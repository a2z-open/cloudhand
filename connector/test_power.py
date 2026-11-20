import unittest
from unittest.mock import patch

from connector import power


class PowerStatusTest(unittest.TestCase):
    def test_closed_lid_mode_requires_ac_and_nominal_thermals(self):
        for source in ("ac", "battery", "unknown"):
            for thermal in ("nominal", "elevated", "unknown"):
                with self.subTest(source=source, thermal=thermal):
                    reason = power.closed_lid_block_reason(power.PowerStatus(source, thermal))
                    if (source, thermal) == ("ac", "nominal"):
                        self.assertIsNone(reason)
                    else:
                        self.assertTrue(reason)

    @patch("connector.power.sys.platform", "darwin")
    @patch("connector.power._read_command")
    def test_mac_reports_ac_and_nominal(self, command):
        command.side_effect = ["Now drawing from 'AC Power'\n", "1", "0"]
        self.assertEqual(power.read_power_status(), power.PowerStatus("ac", "nominal"))

    @patch("connector.power.sys.platform", "darwin")
    @patch("connector.power._read_command")
    def test_mac_blocks_battery_or_incomplete_telemetry(self, command):
        for supply, silicon, thermal, expected in (
            ("Now drawing from 'Battery Power'\n", "1", "0", ("battery", "nominal")),
            ("Now drawing from 'AC Power'\n", "0", "0", ("ac", "unknown")),
            ("Now drawing from 'AC Power'\n", "1", "1", ("ac", "elevated")),
            ("Now drawing from 'AC Power'\n", "1", "2", ("ac", "elevated")),
            ("Now drawing from 'AC Power'\n", "1", "3", ("ac", "elevated")),
            ("Now drawing from 'AC Power'\n", "1", "5", ("ac", "unknown")),
            ("Now drawing from 'UPS Power'\n", "1", None, ("unknown", "unknown")),
        ):
            with self.subTest(supply=supply, silicon=silicon, thermal=thermal):
                command.reset_mock(side_effect=True)
                command.side_effect = [supply, silicon, thermal]
                self.assertEqual(power.read_power_status(), power.PowerStatus(*expected))

    @patch("connector.power.sys.platform", "win32")
    @patch("connector.power._windows_ac_line_status")
    def test_windows_ac_state_does_not_infer_thermals(self, line_status):
        for value, source in ((1, "ac"), (0, "battery"), (255, "unknown"), (None, "unknown")):
            with self.subTest(line_status=value):
                line_status.return_value = value
                self.assertEqual(power.read_power_status(), power.PowerStatus(source, "unknown"))

    @patch("connector.power.sys.platform", "linux")
    def test_unsupported_platform_reports_unknown(self):
        self.assertEqual(power.read_power_status(), power.PowerStatus("unknown", "unknown"))
