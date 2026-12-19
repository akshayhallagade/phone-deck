@echo off
rem One-click setup: start at sign-in, firewall, "Pair a phone" shortcut, then opens the pairing page.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0pc\scripts\setup.ps1" %*
pause
