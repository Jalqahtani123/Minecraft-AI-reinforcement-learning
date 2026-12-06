@echo off
rem MC-PvP-RL-Bot in one double-click: installs anything missing (first run only), then asks which brain and mode
rem to use (Train / Fight / Dashboard / Deploy), starts the local server, bot server and AI brain, and opens
rem the dashboard http://localhost:3001 in your browser.
call "%~dp0scripts\start.bat" %*
if errorlevel 1 pause
