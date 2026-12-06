@echo off
rem Windows 10/11 setup helper. setup.ps1 first checks Java 21+, Python 3.10+ and Node.js 18+ and lists anything
rem missing (exit code 2, message already printed); otherwise it installs PyTorch + Python/Node deps.
where powershell >nul 2>nul
if errorlevel 1 (
    echo [MISSING] Windows PowerShell was not found - it ships with Windows 10/11. Repair Windows or install PowerShell 7 from https://aka.ms/powershell and run this again.
    pause
    exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1"
set SETUPCODE=%errorlevel%
if "%SETUPCODE%"=="2" (
    echo.
    pause
    exit /b 2
)
if not "%SETUPCODE%"=="0" (
    echo.
    echo Setup did not finish - see the message above, fix it and run setup.bat again.
    pause
    exit /b 1
)
pause
