@echo off
rem DriftAI in one double-click: installs anything missing (first run only), starts the local Minecraft
rem server, the bot server and the AI brain, and opens the dashboard http://localhost:3001 in your browser.
rem Pick 1. Start Learning Cycle / 2. Fight Bot / 3. Control My Screen there. train.bat and play.bat still work as shortcuts.
call "%~dp0scripts\start.bat" %*
if errorlevel 1 pause
