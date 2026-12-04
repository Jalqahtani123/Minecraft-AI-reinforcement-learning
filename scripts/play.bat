@echo off
rem DriftAI real-match mode: ONE bot, inference only (no training, no buffers, no disk writes).
rem Asks: [1] Singleplayer world (Open to LAN) or [2] Multiplayer server.
rem Flags skip the menu:  play.bat --lan 55916   |   play.bat --server host:port [--microsoft]
setlocal
cd /d "%~dp0.."
call "%~dp0bootstrap.bat"
if errorlevel 1 exit /b 1
cd /d "%~dp0.."
".venv\Scripts\python.exe" -m rl.play %*
endlocal
