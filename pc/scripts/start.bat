@echo off
title Phone Deck
cd /d "%~dp0.."
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install it with:  winget install OpenJS.NodeJS.LTS
  echo Then close this window and run start.bat again.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Installing dependencies, first run only...
  call npm install --omit=dev
  if errorlevel 1 ( pause & exit /b 1 )
)
node backend\server.js %*
pause
