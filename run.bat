@echo off
cd /d "%~dp0"
where python >nul 2>&1 || (
  echo Python was not found on PATH. Install Python 3.11+ and retry.
  pause
  exit /b 1
)
echo Starting SolarTwin 3D AI server at http://localhost:8000
python server.py
