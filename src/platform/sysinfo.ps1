function Get-SysInfo {
  if (-not $script:siStatic) {
    $c = Get-CimInstance Win32_Processor | Select-Object -First 1
    $script:siStatic = @{ cpu = @{ name = ($c.Name -replace '\s+', ' ').Trim(); cores = [int]$c.NumberOfCores; threads = [int]$c.NumberOfLogicalProcessors; mhz = [int]$c.MaxClockSpeed } }
    try { $script:siStatic.design = [long](Get-CimInstance -Namespace root/wmi -ClassName BatteryStaticData -ErrorAction Stop | Select-Object -First 1).DesignedCapacity } catch { }
  }
  $o = @{ cpu = $script:siStatic.cpu }
  $o.procs = @(Get-Process).Count
  try { $o.cpu.now = [int]((Get-CimInstance Win32_PerfFormattedData_Counters_ProcessorInformation -Filter "Name='_Total'").PercentProcessorPerformance * $o.cpu.mhz / 100) } catch { }
  $os = Get-CimInstance Win32_OperatingSystem
  $o.ram = @{ total = [long]$os.TotalVisibleMemorySize * 1KB; free = [long]$os.FreePhysicalMemory * 1KB; commit = [long]($os.TotalVirtualMemorySize - $os.FreeVirtualMemory) * 1KB; commitMax = [long]$os.TotalVirtualMemorySize * 1KB }
  $o.drives = @([IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady -and $_.DriveType -eq 'Fixed' } | ForEach-Object { @{ name = $_.Name.TrimEnd('\'); label = $_.VolumeLabel; free = $_.AvailableFreeSpace; total = $_.TotalSize } })
  # .NET's own adapter list: much faster than Get-NetAdapter
  $a = [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object { $_.OperationalStatus -eq 'Up' -and $_.NetworkInterfaceType -match 'Wireless80211|Ethernet' -and $_.Description -notmatch 'Virtual|Hyper-V|VPN|Tailscale|Loopback|WSL|vEthernet' } | Select-Object -First 1
  if ($a) {
    $o.net = @{ name = $a.Name; desc = $a.Description; speed = '{0} Mbps' -f [int]($a.Speed / 1000000) }
    $o.net.ip = ($a.GetIPProperties().UnicastAddresses | Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' } | Select-Object -First 1).Address.ToString()
    if ($a.NetworkInterfaceType -eq 'Wireless80211') {
      $w = netsh wlan show interfaces 2>$null
      $o.net.ssid = (($w | Select-String '^\s*SSID\s*:\s*(.*)$' | Select-Object -First 1).Matches.Groups[1].Value)
      $o.net.signal = (($w | Select-String '^\s*Signal\s*:\s*(.*)$' | Select-Object -First 1).Matches.Groups[1].Value)
      $o.net.band = (($w | Select-String '^\s*Band\s*:\s*(.*)$' | Select-Object -First 1).Matches.Groups[1].Value)
    }
  }
  try {
    $full = [long](Get-CimInstance -Namespace root/wmi -ClassName BatteryFullChargedCapacity -ErrorAction Stop | Select-Object -First 1).FullChargedCapacity
    $st = Get-CimInstance -Namespace root/wmi -ClassName BatteryStatus -ErrorAction Stop | Select-Object -First 1
    $o.bat = @{ design = $script:siStatic.design; full = $full; rate = [int]$st.ChargeRate; drain = [int]$st.DischargeRate; volt = [int]$st.Voltage }
  } catch { }
  try { $o.plan = ((powercfg /getactivescheme) -replace '.*\((.*)\).*', '$1') } catch { }
  $o | ConvertTo-Json -Compress -Depth 4
}


# Details for the back of the sys graph cards. Runs on its own, so it never holds up the live numbers.
Get-SysInfo
