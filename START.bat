@echo off
rem DriftAI in one double-click: installs anything missing (first run only), starts the local Minecraft
rem server, the bot server and the AI brain, and opens the dashboard http://localhost:3001 in your browser.
rem Pick TRAIN MY BOT / FIGHT THE BOT / CONTROL MY SCREEN there. train.bat and play.bat still work as shortcuts.
call "%~dp0scripts\start.bat" %*
if errorlevel 1 pause
