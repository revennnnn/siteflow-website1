@echo off
setlocal
cd /d "%~dp0"
title SITEFLOW - local website

echo.
echo SITEFLOW - starting the website...
echo Project folder: "%CD%"
echo.
echo On first launch, create an administrator username and password.
echo Password characters are hidden while typing. This is normal.
echo.

py -3 --version >nul 2>&1
if not errorlevel 1 goto run_with_py

python --version >nul 2>&1
if not errorlevel 1 goto run_with_python

echo ERROR: Python 3.10 or newer was not found.
echo Install it from https://www.python.org/downloads/windows/
echo During installation, enable "Add python.exe to PATH".
goto finish

:run_with_py
py -3 "%~dp0app.py"
goto after_server

:run_with_python
python "%~dp0app.py"

:after_server
if errorlevel 1 (
    echo.
    echo ERROR: The website stopped or could not start. Read the message above.
)

:finish
echo.
echo Press any key to close this window.
pause >nul
endlocal
