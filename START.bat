@echo off
rem MC-RL-bot: double-click this file. No menu and no questions: it checks Java / Python / Node, sets everything up by itself
rem on the first run, repairs config\, restores your brains from the backup folder if this folder is new, starts the dashboard
rem and opens http://localhost:3001. Pick Training, Screen Control, 1v1 Match or Fight Bot there (the local Minecraft server
rem starts only when a mode needs it). Ctrl+C here stops everything and saves the active brain first.
rem Updating or repairing: double-click UPDATE_REPAIR.bat (keeps your brains, custom skills and settings).
setlocal
cd /d "%~dp0"
title MC-RL-bot

where node >nul 2>nul
if errorlevel 1 (
    rem Node.js is the launcher's own runtime: setup.ps1 lists everything that is missing (Java, Python, Node).
    powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup.ps1"
    pause
    exit /b 1
)

node "%~dp0scripts\launcher.js" %*
set CODE=%ERRORLEVEL%
if not "%CODE%"=="0" (
    echo.
    echo MC-RL-bot stopped with exit code %CODE%. Read the message above, fix it and start START.bat again.
    echo If something is broken or out of date, double-click UPDATE_REPAIR.bat first.
    pause
)
endlocal & exit /b %CODE%
