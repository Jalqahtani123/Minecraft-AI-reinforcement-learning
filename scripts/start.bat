@echo off
rem Single entry point (START.bat): bootstrap if needed, then local Paper server + bot server + rl.hub,
rem and open http://localhost:3001 in the default browser as soon as the dashboard answers.
rem The hub starts idle: the dashboard's welcome wizard chooses training, a fight or screen control.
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
echo   DriftAI is starting. Your browser opens http://localhost:3001 in a few seconds.
echo   Keep this window open. Press Ctrl+C here to stop everything (training is saved first).
echo.
start "" /b cmd /c "%~dp0open_when_ready.bat"
node scripts\launcher.js --local-server --bot-early --bot "--mode idle" --bot-log logs\bot.log -- "%CD%\.venv\Scripts\python.exe" -m rl.hub
set CODE=%ERRORLEVEL%
endlocal & exit /b %CODE%
