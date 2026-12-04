@echo off
rem Mode B: 20x parallel self-play. Watch Arena 1 at http://localhost:3000
setlocal
cd /d "%~dp0.."
if not exist ".venv\Scripts\python.exe" (
    echo Run scripts\setup.bat first.
    exit /b 1
)
start "MC RL Bot Server" cmd /k node bot\index.js --mode selfplay
".venv\Scripts\python.exe" -m rl.train --mode selfplay
endlocal
