@echo off
rem Mode A: mannequin target training. Usage: train_mannequin.bat [stand|strafe|jump] [--arenas N]
set VARIANT=%~1
if "%VARIANT%"=="" set VARIANT=stand
shift
call "%~dp0train.bat" --mode mannequin --variant %VARIANT% %1 %2 %3 %4
