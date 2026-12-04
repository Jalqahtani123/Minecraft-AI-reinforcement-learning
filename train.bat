@echo off
rem Double-click launcher: forwards to scripts\train.bat
call "%~dp0scripts\train.bat" %*
if errorlevel 1 pause
