# Lists or picks browser tabs through Windows UI Automation (the screen-reader interface).
#   browser-tabs.ps1 list chrome          -> JSON [{w: window handle, i: tab index, t: title, on: selected}]
#   browser-tabs.ps1 select chrome <w> <i> -> switches that window to that tab and brings it to the front
#   browser-tabs.ps1 close  chrome <w> <i> -> clicks that tab's close (x) button
param([string]$op = 'list', [string]$exe = 'chrome', [long]$hwnd = 0, [int]$idx = -1)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8  # tab titles with · or emoji arrive intact (not as ?)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -Name W -Namespace PdTabs -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);'
$AE = [Windows.Automation.AutomationElement]
$pids = @(Get-Process -Name $exe -ErrorAction SilentlyContinue | ForEach-Object Id)
$tabCond = New-Object Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [Windows.Automation.ControlType]::TabItem)

Add-Type -Namespace PdTabs -Name Enum -MemberDefinition @'
public delegate bool CB(IntPtr h, IntPtr l);
[DllImport("user32.dll")] public static extern bool EnumWindows(CB cb, IntPtr l);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr h);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
public static System.Collections.Generic.List<IntPtr> Find(uint[] pids) {
  var set = new System.Collections.Generic.HashSet<uint>(pids); var list = new System.Collections.Generic.List<IntPtr>();
  EnumWindows((h, l) => {
    uint pid; GetWindowThreadProcessId(h, out pid);
    if (!set.Contains(pid) || !IsWindowVisible(h) || GetWindowTextLength(h) == 0) return true;
    var sb = new System.Text.StringBuilder(64); GetClassName(h, sb, 64);
    if (sb.ToString() == "Chrome_WidgetWin_1") list.Add(h);
    return true;
  }, IntPtr.Zero);
  return list;
}
'@
# Every browser window, on every virtual desktop (the accessibility tree's top level only shows the current desktop).
function Get-Wins {
  if (-not $pids.Count) { return }
  foreach ($h in [PdTabs.Enum]::Find([uint32[]]$pids)) { try { $AE::FromHandle($h) } catch {} }
}
function Get-Tabs($w) { @($w.FindAll([Windows.Automation.TreeScope]::Descendants, $tabCond)) }

if ($op -eq 'list') {
  $out = @()
  # The browser turns its accessibility tree on only when asked, so the first look can come back empty.
  for ($try = 0; $try -lt 3; $try++) {
    $out = @()
    foreach ($w in Get-Wins) {
      $i = 0
      foreach ($t in Get-Tabs $w) {
        $on = $false
        try { $on = $t.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected } catch {}
        $out += [pscustomobject]@{ w = $w.Current.NativeWindowHandle; i = $i; t = $t.Current.Name; on = $on }
        $i++
      }
    }
    if ($out.Count -or -not $pids.Count) { break }
    Start-Sleep -Milliseconds 700
  }
  ConvertTo-Json -InputObject @($out) -Compress
  exit
}

$w = Get-Wins | Where-Object { $_.Current.NativeWindowHandle -eq $hwnd } | Select-Object -First 1
if (-not $w) { throw 'window not found' }
$t = (Get-Tabs $w)[$idx]
if (-not $t) { throw 'tab not found' }
if ($op -eq 'select') {
  $t.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
  $h = [IntPtr]$hwnd
  if ([PdTabs.W]::IsIconic($h)) { [PdTabs.W]::ShowWindow($h, 9) | Out-Null }
  [PdTabs.W]::SetForegroundWindow($h) | Out-Null
} elseif ($op -eq 'close') {
  $bc = New-Object Windows.Automation.PropertyCondition($AE::ControlTypeProperty, [Windows.Automation.ControlType]::Button)
  $b = $t.FindFirst([Windows.Automation.TreeScope]::Descendants, $bc)
  if (-not $b) { throw 'no close button' }
  $b.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
}
'{"ok":true}'
