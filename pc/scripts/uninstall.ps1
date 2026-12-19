# Undo setup.ps1. Run "Uninstall Phone Deck.cmd" (it calls this).
#   -Check       only say what would be done; change nothing.
#   -RemoveData  also delete %APPDATA%\PhoneDeck (paired phones, buttons, settings, log). Kept unless you ask.
# The project folder itself is never deleted: remove it yourself when you are sure.
param([switch]$Check, [switch]$RemoveData)
$ErrorActionPreference = 'Stop'
$here = Split-Path (Split-Path $PSScriptRoot)  # the project folder (this file is in pc\scripts)
$todo = 0
function Step($text) { Write-Host "`n> $text" -ForegroundColor Green }
function Info($text) { Write-Host "  $text" }
function Would($text) { $script:todo++; Write-Host "  $(if ($Check) { 'would: ' } else { '' })$text" -ForegroundColor Yellow }
$admin = @()

Step 'Stop Phone Deck'
$procs = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match '(src|backend)\\(run|server|boot)\.js' -and $_.CommandLine -notmatch 'start-server' }
if ($procs) { Would "stop $(@($procs).Count) running process(es)"; if (-not $Check) { $procs | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } } }
else { Info 'not running' }

Step 'Start at sign-in'
$found = $false
foreach ($f in 'Phone Deck.lnk', 'Phone Deck.vbs') {
  $startup = Join-Path ([Environment]::GetFolderPath('Startup')) $f
  if (Test-Path $startup) { $found = $true; Would "delete $startup"; if (-not $Check) { Remove-Item $startup } }
}
if (-not $found) { Info 'not set up' }

Step 'Start menu and desktop shortcuts'
foreach ($l in (Join-Path ([Environment]::GetFolderPath('Programs')) 'Phone Deck.lnk'), (Join-Path ([Environment]::GetFolderPath('Programs')) 'Phone Deck.url'), (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Phone Deck.lnk')) {
  if (Test-Path $l) { Would "delete $l"; if (-not $Check) { Remove-Item $l } }
}
Get-Process 'Phone Deck' -ErrorAction SilentlyContinue | ForEach-Object { if (-not $Check) { $_.CloseMainWindow() | Out-Null } }

Step 'old "Pair a phone" desktop shortcut'
$lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Pair a phone (Phone Deck).url'
if (Test-Path $lnk) { Would "delete $lnk"; if (-not $Check) { Remove-Item $lnk } } else { Info 'not there' }

Step 'Firewall rules added by setup and allow-firewall.bat'
$rules = @('Phone Deck (node.exe)', 'Phone Deck') | Where-Object { Get-NetFirewallRule -DisplayName $_ -ErrorAction SilentlyContinue }
foreach ($r in $rules) { Would "remove the ""$r"" rule (asks for admin)"; $admin += "Remove-NetFirewallRule -DisplayName '$r'" }
if (-not $rules) { Info 'none (any other node.exe rule is left alone: other programs may need it)' }

Step 'Sign-in screen helper'
cmd /c 'schtasks /Query /TN "Phone Deck (sign-in screen)" >nul 2>&1'
if ($LASTEXITCODE -eq 0) { Would 'remove the boot task (asks for admin)'; $admin += "schtasks /Delete /TN 'Phone Deck (sign-in screen)' /F" } else { Info 'not set up' }

if ($admin.Count -and -not $Check) { Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList '-NoProfile', '-Command', ($admin -join '; ') }

Step 'Your data (%APPDATA%\PhoneDeck)'
$data = Join-Path $env:APPDATA 'PhoneDeck'
if (-not (Test-Path $data)) { Info 'none' }
elseif ($RemoveData) { Would "delete $data (paired phones, buttons, settings, log)"; if (-not $Check) { Remove-Item $data -Recurse -Force } }
else { Info "kept: $data  (add -RemoveData to delete it too)" }

Write-Host "`n$(if ($Check) { "check done: $todo thing(s) to do" } else { "Done. The project folder $here was not touched." })" -ForegroundColor Green
