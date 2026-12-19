@echo off
:: Allows phones on your PRIVATE network to reach Phone Deck on port 8765.
:: Right-click this file and choose "Run as administrator".
net session >nul 2>&1
if errorlevel 1 (
  echo Please right-click allow-firewall.bat and choose "Run as administrator".
  pause
  exit /b 1
)
netsh advfirewall firewall delete rule name="Phone Deck" >nul 2>&1
netsh advfirewall firewall add rule name="Phone Deck" dir=in action=allow protocol=TCP localport=8765 profile=private
echo Done. Make sure your Wi-Fi is set to "Private network" in Windows Settings.
pause
