@echo off
rem Double-click launcher: forwards to scripts\play.bat
call "%~dp0scripts\play.bat" %*
if errorlevel 1 pause
