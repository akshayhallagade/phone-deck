@echo off
rem Undo setup: stop Phone Deck, remove start at sign-in, the shortcut, the firewall rule and the boot helper.
rem Your paired phones and settings are kept unless you run:  "Uninstall Phone Deck.cmd" -RemoveData
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0pc\scripts\uninstall.ps1" %*
pause
