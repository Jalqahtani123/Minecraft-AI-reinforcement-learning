@echo off
rem Single entry point (START.bat): bootstrap if needed, then scripts\launcher.js (interactive brain / mode menu),
rem which starts the local Paper server + bot server + rl.hub. The browser opens http://localhost:3001 when it answers.
setlocal
cd /d "%~dp0.."
call "%~dp0bootstrap.bat"
if errorlevel 1 exit /b 1
cd /d "%~dp0.."
if not exist "local_server\paper.jar" (
    echo local_server\paper.jar is missing. Run scripts\setup.bat first.
    exit /b 1
)
echo.
echo   MC-PvP-RL-Bot: pick a brain and a mode below. The dashboard opens at http://localhost:3001 shortly.
echo   Keep this window open. Press Ctrl+C here to stop everything (the active brain is saved first).
echo.
start "" /b cmd /c "%~dp0open_when_ready.bat"
node scripts\launcher.js %*
set CODE=%ERRORLEVEL%
endlocal & exit /b %CODE%
