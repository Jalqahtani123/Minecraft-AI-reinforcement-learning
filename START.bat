@echo off
rem MC-RL-bot launcher: double-click this file (or run it from a terminal).
rem It checks Java / Python / Node first, sets everything up on the first run, shows the menu, starts the local
rem server + bot server + AI brain and opens the dashboard at http://localhost:3001. Ctrl+C stops everything
rem and saves the active brain first. Menu: 1) Start Training  2) Screen Control Mode  3) Update and Repair Repository
rem (option 3 keeps your brains, custom skills and settings; they are also backed up to the .mc-rl-bot-backups folder in your user profile).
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
    pause
)
endlocal & exit /b %CODE%
