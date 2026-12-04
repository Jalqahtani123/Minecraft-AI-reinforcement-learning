@echo off
rem Auto-curriculum training on any number of parallel arenas.
rem Usage: train.bat [--arenas N] [other rl.train flags, e.g. --stage scripted_pvp_bot]
rem Watch the single spectator window at http://localhost:3000
setlocal enabledelayedexpansion
cd /d "%~dp0.."
if not exist ".venv\Scripts\python.exe" (
    echo Run scripts\setup.bat first.
    exit /b 1
)

set ARENAS=
set EXTRA=
:parse
if "%~1"=="" goto parsed
if /I "%~1"=="--arenas" (
    set ARENAS=%~2
    shift
    shift
    goto parse
)
set EXTRA=!EXTRA! %1
shift
goto parse
:parsed

if "%ARENAS%"=="" (
    set /p "ARENAS=Enter number of parallel arenas [default 20]: "
    if "!ARENAS!"=="" set ARENAS=20
)
echo !ARENAS!| findstr /R "^[1-9][0-9]*$" >nul
if errorlevel 1 (
    echo Invalid arena count "!ARENAS!": enter a whole number ^>= 1.
    exit /b 1
)

start "MC RL Bot Server" cmd /k node bot\index.js --arenas !ARENAS! --mode mannequin
".venv\Scripts\python.exe" -m rl.train --arenas !ARENAS! !EXTRA!
endlocal
