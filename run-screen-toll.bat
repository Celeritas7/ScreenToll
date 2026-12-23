@echo off
title Screen Toll local server
REM Double-click to run the app locally. Leave this window open while testing.
cd /d "%~dp0"
where npm >nul 2>nul || (
  echo Node.js is needed. Install the LTS version from https://nodejs.org and try again.
  pause & goto :eof
)
if not exist node_modules call npm ci
if errorlevel 1 ( pause & goto :eof )
echo   Open: http://localhost:5190/   (Close this window to stop.)
call npm run dev -- --open
pause
