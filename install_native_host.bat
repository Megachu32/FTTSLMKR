@echo off
cd /d "%~dp0"
set PYTHONDONTWRITEBYTECODE=1
python -B install_native_host.py %*
pause
