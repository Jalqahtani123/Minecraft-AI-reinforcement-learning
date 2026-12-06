@echo off
rem Convenience wrapper: same as scripts\setup.bat (checks Java 21+, Python 3.10+, Node.js 18+, then installs).
call "%~dp0scripts\setup.bat"
exit /b %errorlevel%
