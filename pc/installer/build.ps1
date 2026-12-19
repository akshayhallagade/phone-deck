# Builds dist\PhoneDeck-Setup-<version>.exe (dist\ in the top folder)
#   1. builds the desktop app (pc\desktop)
#   2. gathers everything the installed copy needs into pc\installer\stage
#      (same shape as the project: app\pc\backend, app\pc\ui, app\mobile\web, app\dist)
#   3. runs Inno Setup's compiler on pc\installer\PhoneDeck.iss
$ErrorActionPreference = 'Stop'
$pc = Split-Path $PSScriptRoot
$root = Split-Path $pc
$stage = Join-Path $PSScriptRoot 'stage'
$version = (Get-Content (Join-Path $pc 'package.json') -Raw | ConvertFrom-Json).version
$iscc = @("$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe", "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) { throw 'Inno Setup 6 is not installed (winget install JRSoftware.InnoSetup)' }

Write-Host '> desktop app'
$build = Join-Path $PSScriptRoot 'desktop-build'  # not desktop\publish: that copy may be open and locked
dotnet publish (Join-Path $pc 'desktop') -c Release -o $build | Out-Null
if ($LASTEXITCODE) { throw 'desktop app build failed' }

Write-Host '> gather files'
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory "$stage\app\dist", "$stage\app\pc", "$stage\app\mobile", "$stage\node" | Out-Null
Get-ChildItem $build -Exclude *.pdb, *.xml, Microsoft.Web.WebView2.Wpf.dll | Copy-Item -Destination $stage -Recurse
foreach ($d in 'backend', 'ui', 'defaults', 'node_modules') { Copy-Item (Join-Path $pc $d) "$stage\app\pc\$d" -Recurse }
Copy-Item (Join-Path $pc 'package.json') "$stage\app\pc"
Copy-Item (Join-Path $root 'mobile\web') "$stage\app\mobile\web" -Recurse
Copy-Item (Get-Command node).Source "$stage\node\node.exe"
$apk = Join-Path $root 'dist\PhoneDeck.apk'
if (Test-Path $apk) {
  Copy-Item $apk "$stage\app\dist"
  # the phone-app version, so an installed copy can offer updates without the Android SDK
  $bt = Get-ChildItem "$env:LOCALAPPDATA\Android\Sdk\build-tools" -Directory -ErrorAction SilentlyContinue | Sort-Object { [version]$_.Name } | Select-Object -Last 1
  if ($bt) {
    $m = [regex]::Match((& "$($bt.FullName)\aapt2.exe" dump badging $apk | Select-Object -First 1), "versionCode='(\d+)' versionName='([^']+)'")
    if ($m.Success) { @{ code = [int]$m.Groups[1].Value; name = $m.Groups[2].Value } | ConvertTo-Json -Compress | Set-Content "$stage\app\dist\PhoneDeck.apk.json" -Encoding ASCII }
  }
}

Write-Host "> installer $version"
$env:PD_VERSION = $version
& $iscc /Q (Join-Path $PSScriptRoot 'PhoneDeck.iss')
if ($LASTEXITCODE) { throw 'Inno Setup failed' }
Remove-Item $stage -Recurse -Force
Get-Item (Join-Path $root "dist\PhoneDeck-Setup-$version.exe") | ForEach-Object { '{0}  {1:N1} MB' -f $_.FullName, ($_.Length / 1MB) }
