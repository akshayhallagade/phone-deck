# Stops Phone Deck from starting when you sign in to Windows.
$lnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'Phone Deck.lnk'
if (Test-Path $lnk) { Remove-Item $lnk; Write-Host 'Autostart removed.' } else { Write-Host 'Autostart was not set up.' }
