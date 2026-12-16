# Starts Phone Deck automatically (minimized) when you sign in to Windows.
# Run:  powershell -ExecutionPolicy Bypass -File scripts\autostart-on.ps1
$root = Split-Path -Parent $PSScriptRoot
$startup = [Environment]::GetFolderPath('Startup')
$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut((Join-Path $startup 'Phone Deck.lnk'))
$lnk.TargetPath = Join-Path $root 'start.bat'
$lnk.Arguments = '--no-open'
$lnk.WorkingDirectory = $root
$lnk.WindowStyle = 7   # minimized
$lnk.Save()
Write-Host "Phone Deck will start when you sign in. Shortcut: $($lnk.FullName)"
