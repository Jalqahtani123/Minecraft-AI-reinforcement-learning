@echo off
rem Windows 11 setup helper: installs Intel XPU PyTorch + Python/Node deps.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1"
if errorlevel 1 (
    echo Setup failed.
    pause
    exit /b 1
)
pause
