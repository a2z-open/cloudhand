@echo off
cd /d "%~dp0"
where py >nul 2>nul
if errorlevel 1 (
    where python >nul 2>nul
    if errorlevel 1 (
        echo Install Python 3.10 or later from python.org, then reopen this launcher.
        pause
        exit /b 1
    )
    python connector.py setup
) else (
    py -3 connector.py setup
)
if errorlevel 1 pause
