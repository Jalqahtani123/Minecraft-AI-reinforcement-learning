@echo off
rem One-click updater: backs up your brains / config / custom skills (into models/trash_backups/update_backups/), pulls the latest version, merges new
rem config defaults and refreshes dependencies. Your own files are never overwritten.
setlocal
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
    echo Node.js 18+ is required: https://nodejs.org
    pause
    exit /b 1
)
where git >nul 2>&1
if errorlevel 1 (
    echo git is required: https://git-scm.com
    pause
    exit /b 1
)
node scripts\updater.js %*
set CODE=%ERRORLEVEL%
echo.
pause
endlocal & exit /b %CODE%
