@echo off
rem MC-RL-bot Update and Repair: double-click this file (close START.bat first).
rem 1. Backs up models\ (your brains), your custom skills\ and config\settings.json to the .mc-rl-bot-backups folder in your
rem    user profile, BEFORE anything else.
rem 2. Pulls the latest code safely (git pull --ff-only; never deletes or overwrites brains, skills, settings or local_server\).
rem 3. Repairs the environment: Python .venv, PyTorch, Python + npm packages, config self-heal and the local server files.
rem The window stays open at the end so you can read what happened.
setlocal
cd /d "%~dp0"
title MC-RL-bot - Update and Repair

where node >nul 2>nul
if errorlevel 1 (
    rem Node.js runs the updater itself: setup.ps1 lists everything that is missing (Java, Python, Node).
    powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup.ps1"
    pause
    exit /b 1
)

node "%~dp0scripts\launcher.js" --choice 3 %*
set CODE=%ERRORLEVEL%
echo.
if "%CODE%"=="0" (
    echo Update and Repair finished. Start MC-RL-bot with START.bat.
) else if "%CODE%"=="3" (
    echo MC-RL-bot is still running: close the START.bat window first, then run UPDATE_REPAIR.bat again. Nothing was changed.
) else (
    echo Update and Repair stopped with exit code %CODE%. Read the message above. Your brains, skills and settings were kept.
)
pause
endlocal & exit /b %CODE%
