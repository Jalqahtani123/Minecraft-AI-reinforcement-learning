@echo off
rem Mode A: mannequin target training. Usage: train_mannequin.bat [stand|strafe|jump]
setlocal
cd /d "%~dp0.."
if not exist ".venv\Scripts\python.exe" (
    echo Run scripts\setup.bat first.
    exit /b 1
)
set VARIANT=%~1
if "%VARIANT%"=="" set VARIANT=stand
start "MC RL Bot Server" cmd /k node bot\index.js --mode mannequin --variant %VARIANT%
".venv\Scripts\python.exe" -m rl.train --mode mannequin --variant %VARIANT%
endlocal
