@echo off
rem Mode C: DriftAI real-match mode. Inference only - collects zero data.
setlocal
cd /d "%~dp0.."
if not exist ".venv\Scripts\python.exe" (
    echo Run scripts\setup.bat first.
    exit /b 1
)
start "MC RL Bot Server" cmd /k node bot\index.js --mode play
".venv\Scripts\python.exe" -m rl.play
endlocal
