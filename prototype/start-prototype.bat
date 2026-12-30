@echo off
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
  echo Python not found. Please run: python -m http.server 8080
  pause
  exit /b 1
)
echo Starting prototype at http://localhost:8080/
start "" cmd /c "timeout /t 1 /nobreak >nul & start http://localhost:8080/"
python -m http.server 8080
