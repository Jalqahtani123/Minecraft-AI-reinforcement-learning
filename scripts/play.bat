@echo off
rem DriftAI real-match mode: 1-10 bots (1v1/2v2/3v3/NvN), inference only (no training, no buffers, no disk writes).
rem Asks: [1] Singleplayer world (Open to LAN) or [2] Multiplayer server, then 1v1 / 2v2 / 3v3 / Custom NvN.
rem Flags skip the menu:  play.bat --lan 55916   |   play.bat --server host:port [--microsoft] [--bots N]
setlocal
cd /d "%~dp0.."
call "%~dp0bootstrap.bat"
if errorlevel 1 exit /b 1
cd /d "%~dp0.."
".venv\Scripts\python.exe" -m rl.play %*
endlocal
