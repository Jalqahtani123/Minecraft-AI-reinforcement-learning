@echo off
rem First-run bootstrap used by START.bat.
rem If .venv or node_modules is missing, runs scripts\setup.ps1 once (Java, PyTorch XPU, Python and Node
rem dependencies, local Paper server files), then returns so the caller can launch straight away.
cd /d "%~dp0.."
set NEEDSETUP=
if not exist ".venv\Scripts\python.exe" set NEEDSETUP=1
if not exist "node_modules" set NEEDSETUP=1
if not defined NEEDSETUP exit /b 0

echo.
echo First run detected: installing everything needed. This takes several minutes and needs internet.
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1"
set SETUPCODE=%errorlevel%
if "%SETUPCODE%"=="2" (
    echo.
    pause
    exit /b 1
)
if not "%SETUPCODE%"=="0" (
    echo.
    echo Setup failed - see the messages above. Fix the problem and start this script again.
    pause
    exit /b 1
)
if not exist ".venv\Scripts\python.exe" (
    echo Setup finished but .venv was not created. Is Python 3.10-3.14 installed and on PATH?
    pause
    exit /b 1
)
if not exist "node_modules" (
    echo Setup finished but node_modules was not created. Is Node.js 18+ installed and on PATH?
    pause
    exit /b 1
)
exit /b 0
