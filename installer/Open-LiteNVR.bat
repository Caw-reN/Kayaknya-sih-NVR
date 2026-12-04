@echo off
setlocal
set "APP_DIR=%~dp0"
tasklist /FI "IMAGENAME eq nvr.exe" 2>NUL | find /I "nvr.exe" >NUL
if errorlevel 1 (
    start "" "%APP_DIR%nvr.exe"
    timeout /t 2 /nobreak >NUL
)
start "" "http://localhost:8080"
endlocal

