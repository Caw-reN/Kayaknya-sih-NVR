@echo off
taskkill /F /IM nvr.exe >NUL 2>&1
taskkill /F /IM go2rtc.exe >NUL 2>&1
echo LiteNVR telah dihentikan.
timeout /t 2 /nobreak >NUL

