# Phone Deck quick settings, loaded into winhub.ps1 the first time the page asks (Use-Quick).
# Radios (Wi-Fi / Bluetooth), Wi-Fi details, Bluetooth devices, mobile hotspot.
# Wi-Fi and Bluetooth can only be turned ON from the phone: turning Wi-Fi off would cut the phone off.
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$script:asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | ? { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function script:Wait-Rt($op, [Type]$t) { $task = $script:asTask.MakeGenericMethod($t).Invoke($null, @($op)); $task.Wait(-1) | Out-Null; $task.Result }
[Windows.Devices.Radios.Radio, Windows.System.Devices, ContentType = WindowsRuntime] | Out-Null
[Windows.Networking.Connectivity.NetworkInformation, Windows.Networking.Connectivity, ContentType = WindowsRuntime] | Out-Null
[Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager, Windows.Networking.NetworkOperators, ContentType = WindowsRuntime] | Out-Null

function script:Get-QRadios { Wait-Rt ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]]) }
function script:Get-QTether {
  $p = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile()
  if (-not $p) { return $null }
  try { [Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager]::CreateFromConnectionProfile($p) } catch { $null }
}
function script:Get-QState {
  $out = @{}
  foreach ($r in Get-QRadios) { if ("$($r.Kind)" -eq 'WiFi') { $out.wifi = @{ on = ("$($r.State)" -eq 'On') } } elseif ("$($r.Kind)" -eq 'Bluetooth') { $out.bt = @{ on = ("$($r.State)" -eq 'On') } } }
  if ($out.wifi) { # name, signal, band, speed of the network the PC is on
    $w = netsh wlan show interfaces
    $g = { param($k) ($w | Select-String "^\s+$k\s+:\s+(.+)$" | Select -First 1 | % { $_.Matches[0].Groups[1].Value.Trim() }) }
    $out.wifi.state = & $g 'State'; $out.wifi.ssid = & $g 'SSID'; $out.wifi.signal = & $g 'Signal'; $out.wifi.band = & $g 'Band'; $out.wifi.speed = & $g 'Receive rate \(Mbps\)'
  }
  $tm = Get-QTether
  if ($tm) { $out.hotspot = @{ on = ("$($tm.TetheringOperationalState)" -eq 'On'); clients = $tm.ClientCount; max = $tm.MaxClientCount } }
  ConvertTo-Json $out -Compress -Depth 4
}
function script:Get-QBt { # paired Bluetooth devices and which are connected now (slow-ish: the agent caches it)
  $d = @(Get-PnpDevice -Class Bluetooth -PresentOnly -EA SilentlyContinue | ? { $_.InstanceId -like 'BTHENUM\DEV_*' -or $_.InstanceId -like 'BTHLE\DEV_*' })
  if (-not $d.Count) { return '[]' }
  $conn = @{}
  Get-PnpDeviceProperty -InstanceId @($d.InstanceId) -KeyName '{83DA6326-97A6-4088-9453-A1923F573B29} 15' -EA SilentlyContinue | % { $conn[$_.InstanceId] = [bool]$_.Data }
  $seen = @{}
  $list = foreach ($x in $d) { $n = $x.FriendlyName; if ($seen[$n]) { if ($conn[$x.InstanceId]) { $seen[$n].on = $true }; continue }; $o = @{ name = $n; on = [bool]$conn[$x.InstanceId] }; $seen[$n] = $o; $o }
  ConvertTo-Json -Compress -InputObject @($list | Sort-Object { -[int]$_.on }, { $_.name })
}
function script:Set-QBtOn {
  $r = Get-QRadios | ? { "$($_.Kind)" -eq 'Bluetooth' } | Select -First 1
  if (-not $r) { throw 'This PC has no Bluetooth' }
  $null = Wait-Rt ([Windows.Devices.Radios.Radio]::RequestAccessAsync()) ([Windows.Devices.Radios.RadioAccessStatus])
  $null = Wait-Rt ($r.SetStateAsync([Windows.Devices.Radios.RadioState]::On)) ([Windows.Devices.Radios.RadioAccessStatus])
  Get-QState
}
function script:Set-QHotspot([bool]$on) {
  $tm = Get-QTether; if (-not $tm) { throw 'Mobile hotspot needs an internet connection' }
  $res = if ($on) { Wait-Rt ($tm.StartTetheringAsync()) ([Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult]) } else { Wait-Rt ($tm.StopTetheringAsync()) ([Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult]) }
  if ("$($res.Status)" -ne 'Success') { throw "Hotspot: $($res.Status) $($res.AdditionalErrorMessage)" }
  Start-Sleep -Milliseconds 800
  Get-QState
}
