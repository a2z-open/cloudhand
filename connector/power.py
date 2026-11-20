"""Read local power telemetry for an optional closed-lid mode."""

import ctypes
import json
import subprocess
import sys
from dataclasses import asdict, dataclass
from typing import Literal

PowerSource = Literal["ac", "battery", "unknown"]
ThermalState = Literal["nominal", "elevated", "unknown"]


@dataclass(frozen=True)
class PowerStatus:
    source: PowerSource
    thermal: ThermalState


def _read_command(*arguments: str) -> str | None:
    try:
        result = subprocess.run(
            arguments, capture_output=True, encoding="utf-8", check=True, timeout=2,
        )
    except (OSError, UnicodeError, subprocess.SubprocessError):
        return None
    return result.stdout.strip()


def _windows_ac_line_status() -> int | None:
    class SystemPowerStatus(ctypes.Structure):
        _fields_ = [
            ("ac_line_status", ctypes.c_uint8),
            ("battery_flag", ctypes.c_uint8),
            ("battery_life_percent", ctypes.c_uint8),
            ("system_status_flag", ctypes.c_uint8),
            ("battery_life_time", ctypes.c_uint32),
            ("battery_full_life_time", ctypes.c_uint32),
        ]

    status = SystemPowerStatus()
    try:
        if ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(status)):
            return status.ac_line_status
    except (AttributeError, OSError):
        pass
    return None


def read_power_status() -> PowerStatus:
    """Sample OS telemetry without changing the machine's power policy."""
    source: PowerSource = "unknown"
    thermal: ThermalState = "unknown"
    if sys.platform == "darwin":
        supply = (_read_command("/usr/bin/pmset", "-g", "batt") or "").splitlines()
        if supply[:1] == ["Now drawing from 'AC Power'"]:
            source = "ac"
        elif supply[:1] == ["Now drawing from 'Battery Power'"]:
            source = "battery"

        # Foundation can report nominal on older hardware without thermal awareness.
        if _read_command("/usr/sbin/sysctl", "-n", "hw.optional.arm64") == "1":
            state = _read_command(
                "/usr/bin/osascript", "-l", "JavaScript", "-e",
                'ObjC.import("Foundation"); Number($.NSProcessInfo.processInfo.thermalState)',
            )
            if state == "0":
                thermal = "nominal"
            elif state in {"1", "2", "3"}:
                thermal = "elevated"
    elif sys.platform == "win32":
        line_status = _windows_ac_line_status()
        if line_status == 1:
            source = "ac"
        elif line_status == 0:
            source = "battery"
    return PowerStatus(source=source, thermal=thermal)


def closed_lid_block_reason(status: PowerStatus) -> str | None:
    """Check the sampled signals for closed-lid mode after local opt-in."""
    if status.source != "ac":
        return "Closed-lid work requires confirmed AC power."
    if status.thermal != "nominal":
        return "Closed-lid work requires confirmed nominal thermal status."
    return None


if __name__ == "__main__":
    status = read_power_status()
    print(json.dumps({**asdict(status), "closed_lid_block_reason": closed_lid_block_reason(status)}))
