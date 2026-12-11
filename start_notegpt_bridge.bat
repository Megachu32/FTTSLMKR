@echo off
cd /d "%~dp0"
set PYTHONDONTWRITEBYTECODE=1
python -B notegpt_bridge.py
pause
