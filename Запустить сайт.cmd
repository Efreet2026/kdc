@echo off
chcp 65001 >nul
cd /d "%~dp0"
title KEN DALA
start "" /min cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:7700"
node server.js
pause
