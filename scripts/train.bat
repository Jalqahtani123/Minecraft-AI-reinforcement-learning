@echo off
rem Auto-curriculum training on any number of parallel arenas, 100% on this laptop.
rem Starts local_server\paper.jar (java -Xms2G -Xmx3G -jar paper.jar --nogui) in the background,
rem waits for 127.0.0.1:25565, runs the bot server + trainer on the Intel Arc GPU (xpu) and stops the
rem local server cleanly when training exits.
rem Usage: train.bat [--arenas N] [--no-server] [other rl.train flags, e.g. --stage scripted_pvp_bot]
rem Dashboard: http://localhost:3001 (phone: http://<LAN-IP>:3001). Type commands (save, pause, duel, team 2...) or Ctrl+C to save and quit.
setlocal enabledelayedexpansion
cd /d "%~dp0.."
call "%~dp0bootstrap.bat"
if errorlevel 1 exit /b 1
cd /d "%~dp0.."

set ARENAS=
set EXTRA=
set LAUNCH=--local-server
:parse
if "%~1"=="" goto parsed
if /I "%~1"=="--arenas" (
    set ARENAS=%~2
    shift
    shift
    goto parse
)
if /I "%~1"=="--no-server" (
    set LAUNCH=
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

if not "!LAUNCH!"=="" if not exist "local_server\paper.jar" (
    echo local_server\paper.jar is missing. Run scripts\setup.bat first.
    exit /b 1
)

node scripts\launcher.js !LAUNCH! --bot "--arenas !ARENAS! --mode mannequin" --bot-log logs\bot.log -- "%CD%\.venv\Scripts\python.exe" -m rl.train --arenas !ARENAS! !EXTRA!
set CODE=%ERRORLEVEL%
endlocal & exit /b %CODE%
