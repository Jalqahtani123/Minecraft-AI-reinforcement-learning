@echo off
rem Double-click launcher: forwards to scripts\train_mannequin.bat
call "%~dp0scripts\train_mannequin.bat" %*
if errorlevel 1 pause
