# One-click setup of Phone Deck on a Windows PC. Run "Setup Phone Deck.cmd" (it calls this).
#   -Check             only say what would be done; change nothing.
#   -BootHelper        also add the "before sign-in" helper (Windows asks for admin). See pc/backend/boot.js.
#   -RemoveBootHelper  take that helper away again.
# Steps: Node.js (offers to install it) -> packages -> start at sign-in -> Start menu and desktop shortcuts
#        -> firewall rule (asks for admin) -> Public network check -> start Phone Deck and open the pairing page.
param([switch]$Check, [switch]$BootHelper, [switch]$RemoveBootHelper)
$ErrorActionPreference = 'Stop'
$here = Split-Path $PSScriptRoot  # the pc folder
$todo = 0
function Step($text) { Write-Host "`n> $text" -ForegroundColor Green }
function Info($text) { Write-Host "  $text" }
function Would($text) { $script:todo++; Write-Host "  $(if ($Check) { 'would: ' } else { '' })$text" -ForegroundColor Yellow }

# the port Phone Deck answers on: settings.json can change it (default 8765)
$port = 8765
try { $p = (Get-Content (Join-Path $env:APPDATA 'PhoneDeck\settings.json') -Raw | ConvertFrom-Json).port; if ($p) { $port = [int]$p } } catch { }

Step 'Node.js'
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node -and -not $Check -and (Get-Command winget -ErrorAction SilentlyContinue) -and (Read-Host '  Node.js is not installed. Install it now with winget? (y/n)') -match '^y') {
  winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
  # this window still has the old PATH: read it again so node is found without reopening
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
}
if (-not $node) {
  Write-Host '  Node.js is not installed. Install it first (then run setup again):' -ForegroundColor Red
  Write-Host '    winget install OpenJS.NodeJS.LTS'
  exit 1
}
$v = (& node -v).TrimStart('v'); Info "found $v at $node"
if ([version]$v -lt [version]'22.5') { Write-Host '  Phone Deck needs Node.js 22.5 or newer. Update it: winget upgrade OpenJS.NodeJS.LTS' -ForegroundColor Red; exit 1 }

Step 'Packages'
if (Test-Path (Join-Path $here 'node_modules\ws')) { Info 'already installed' }
else { Would 'npm install (first run only)'; if (-not $Check) { Push-Location $here; npm install --omit=dev; Pop-Location } }

Step 'Start at sign-in'
$startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'Phone Deck.vbs'
$vbs = @"
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "$here"
sh.Run "node backend\run.js --no-open", 0, False
"@
$appExe = Join-Path $here 'desktop\publish\Phone Deck.exe'
$lnkStart = Join-Path ([Environment]::GetFolderPath('Startup')) 'Phone Deck.lnk'
# a shortcut counts only if it still points at this copy (folders moved -> it points nowhere)
function Test-Lnk($lnk, $target) { (Test-Path $lnk) -and ((New-Object -ComObject WScript.Shell).CreateShortcut($lnk).TargetPath -ieq $target) }
if (Test-Path $appExe) {
  # the Phone Deck app itself starts it ("Phone Deck" with its icon in Task Manager > Startup apps)
  if (Test-Lnk $lnkStart $appExe) { Info 'already set up (Phone Deck app)' }
  else { Would "create $lnkStart"; if (-not $Check) { $sc = (New-Object -ComObject WScript.Shell).CreateShortcut($lnkStart); $sc.TargetPath = $appExe; $sc.Arguments = '--startup'; $sc.WorkingDirectory = Split-Path $appExe; $sc.Description = 'Starts Phone Deck in the background'; $sc.Save() } }
  if (Test-Path $startup) { Would "remove the older $startup"; if (-not $Check) { Remove-Item $startup } }
}
elseif ((Test-Path $startup) -and (((Get-Content $startup -Raw) -replace "`r").Trim() -eq ($vbs -replace "`r").Trim())) { Info 'already set up' }
else { Would "write $startup"; if (-not $Check) { New-Item -ItemType Directory -Force "$env:APPDATA\PhoneDeck" | Out-Null; Set-Content -Path $startup -Value $vbs -Encoding ASCII } }

Step 'Phone Deck app: Start menu and desktop shortcuts'
$exe = Join-Path $here 'desktop\publish\Phone Deck.exe'
if (-not (Test-Path $exe) -and (Get-Command dotnet -ErrorAction SilentlyContinue)) {
  Would 'build the Phone Deck app (desktop folder)'
  if (-not $Check) { dotnet publish (Join-Path $here 'desktop') -c Release -r win-x64 --self-contained false -o (Split-Path $exe) | Out-Null }
}
if (Test-Path $exe) {
  foreach ($dir in [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop')) {
    $lnk = Join-Path $dir 'Phone Deck.lnk'
    if (Test-Lnk $lnk $exe) { Info "already there: $lnk" }
    else { Would "create $lnk"; if (-not $Check) { $sc = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk); $sc.TargetPath = $exe; $sc.WorkingDirectory = Split-Path $exe; $sc.Description = 'Phone Deck settings'; $sc.Save() } }
  }
} else {
  # no app (needs the .NET SDK): a Start menu entry that opens the settings page in the browser, so "Start menu > Phone Deck" still works
  Info 'the app is not built (needs the .NET SDK): settings open in the browser instead'
  $url = Join-Path ([Environment]::GetFolderPath('Programs')) 'Phone Deck.url'
  $want = "[InternetShortcut]`r`nURL=http://localhost:$port/settings`r`n"
  if ((Test-Path $url) -and (Get-Content $url -Raw) -eq $want) { Info "already there: $url" }
  else { Would "create $url"; if (-not $Check) { Set-Content -Path $url -Value $want -Encoding ASCII -NoNewline } }
}

Step 'Firewall (lets the phone reach this PC on private networks)'
$rule = Get-NetFirewallApplicationFilter -ErrorAction SilentlyContinue | Where-Object { $_.Program -ieq $node } | Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and $_.Action -eq 'Allow' }
if ($rule) { Info 'node.exe is already allowed' }
else {
  Would 'allow node.exe on private networks (Windows will ask for admin)'
  if (-not $Check) {
    $cmd = "New-NetFirewallRule -DisplayName 'Phone Deck (node.exe)' -Program '$node' -Direction Inbound -Action Allow -Profile Private"
    Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList '-NoProfile', '-Command', $cmd
  }
}

Step 'Network type (Windows only lets phones in on Private networks)'
# a new Wi-Fi is often marked Public: the firewall rule above then doesn't apply and the phone can't find the PC
$public = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object { $_.NetworkCategory -eq 'Public' -and $_.InterfaceAlias -notmatch 'Tailscale|vEthernet|VirtualBox|VMware' })
if (-not $public) { Info 'Private: phones on this network can reach the PC' }
foreach ($n in $public) {
  Would "set ""$($n.Name)"" ($($n.InterfaceAlias)) to Private (asks for admin). Only say yes for your home network."
  if (-not $Check -and (Read-Host "  ""$($n.Name)"" is Public, so phones can't connect. Is it your home network? Make it Private (y/n)") -match '^y') {
    Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList '-NoProfile', '-Command', "Set-NetConnectionProfile -InterfaceIndex $($n.InterfaceIndex) -NetworkCategory Private"
  }
}

Step 'Tailscale (to use the phone away from home)'
if (Get-Command tailscale -ErrorAction SilentlyContinue) { Info 'installed' } else { Info 'not installed. Optional: winget install Tailscale.Tailscale, then sign in on the PC and the phone with the same account.' }

if ($BootHelper -or $RemoveBootHelper) {
  Step 'Before sign-in helper (restart / shut down from the phone at the sign-in screen)'
  $task = 'Phone Deck (sign-in screen)'
  if ($RemoveBootHelper) { $cmd = "schtasks /Delete /TN '$task' /F" ; Would 'remove the boot task' }
  else {
    $data = Join-Path $env:APPDATA 'PhoneDeck'
    $run = "cmd /c set PHONEDECK_DATA=$data&& `"$node`" `"$here\backend\boot.js`" >> `"$data\boot.log`" 2>&1"
    $cmd = "schtasks /Create /TN '$task' /SC ONSTART /RU SYSTEM /RL HIGHEST /F /TR '$($run -replace "'", "''")'"
    Would 'add a task that starts backend\boot.js when Windows starts'
  }
  if (-not $Check) { Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList '-NoProfile', '-Command', $cmd }
}

Step 'Start Phone Deck'
$up = { try { (Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "http://127.0.0.1:$port/api/hello").StatusCode -eq 200 } catch { $false } }
if (& $up) { Info 'already running (tray icon by the clock)' }
else {
  Would 'start it now'
  # with the app built, the .vbs was removed above: start it the same way sign-in does
  if (-not $Check) { if (Test-Path $appExe) { Start-Process $appExe -ArgumentList '--startup' } else { Start-Process wscript.exe -ArgumentList "`"$startup`"" } }
}
if (-not $Check) {
  # the app's own pair window waits for Phone Deck by itself; the browser needs it running first (up to 30 s)
  if (Test-Path $appExe) { Start-Process $appExe -ArgumentList 'pair' }
  else { for ($i = 0; $i -lt 30 -and -not (& $up); $i++) { Start-Sleep 1 }; Start-Process "http://localhost:$port/pair" }
}

Write-Host "`n$(if ($Check) { "check done: $todo thing(s) to do" } else { 'Done. Scan the QR code on the pairing page with the Phone Deck app.' })" -ForegroundColor Green
