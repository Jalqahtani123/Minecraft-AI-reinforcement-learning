@echo off
rem Opens the dashboard in the default browser as soon as it answers (gives up waiting after ~2 minutes).
rem Uses ping as the delay (timeout would read keys from the shared console).
setlocal
set URL=http://localhost:3001
where curl >nul 2>&1
if errorlevel 1 (
    ping -n 8 127.0.0.1 >nul
    goto open
)
set /a TRIES=0
:wait
set /a TRIES+=1
curl -s -o nul -m 2 %URL%/api/ping >nul 2>&1
if not errorlevel 1 goto open
if %TRIES% GEQ 120 goto open
ping -n 2 127.0.0.1 >nul
goto wait
:open
start "" "http://localhost:3001"
endlocal
