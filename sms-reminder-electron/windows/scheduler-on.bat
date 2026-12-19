@echo off
setlocal
cd /d "%~dp0"
set "START_TOOL_TIME=10:55"
net session >nul 2>nul
if errorlevel 1 (
  echo Right-click scheduler-on.bat and choose Run as administrator.
  pause
  exit /b 1
)
echo Configure 24/7 startup and remove the old Electron restart and lock tasks.
set /p "REMINDER_CHOICE=Auto start Appointment + 6M Recall monitoring? [Y/n]: "
set "MONITOR_OPTION="
if /i "%REMINDER_CHOICE%"=="n" set "MONITOR_OPTION=-NoMonitoring"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-scheduler-tasks.ps1" -AppDir "%~dp0." -StartTool "%START_TOOL_TIME%" %MONITOR_OPTION%
set "RESULT=%errorlevel%"
pause
exit /b %RESULT%
