# Phone Deck tray icon. Started by src/tray.js.
# stdin  (from Phone Deck): "state <green|grey|red> <tooltip>"  and  "note <title>|<text>"
# stdout (to Phone Deck):   "pair" "restart" "log" "quit"
# When Phone Deck stops, stdin closes and this script exits with it.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$ErrorActionPreference = 'Stop'
$out = [Console]::Out

$logo = [Drawing.Image]::FromFile((Join-Path $PSScriptRoot '..\..\public\icons\icon-192.png'))
function Make-Icon([string]$color) {
  # the app logo with a small status dot in the corner
  $bmp = New-Object Drawing.Bitmap 32, 32
  $g = [Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.InterpolationMode = 'HighQualityBicubic'
  $g.DrawImage($logo, 0, 0, 32, 32)
  $c = @{ green = '#4ADE80'; grey = '#8A958E'; red = '#F87171' }[$color]
  $g.FillEllipse((New-Object Drawing.SolidBrush ([Drawing.ColorTranslator]::FromHtml('#0B0E0C'))), 17, 17, 15, 15)
  $g.FillEllipse((New-Object Drawing.SolidBrush ([Drawing.ColorTranslator]::FromHtml($c))), 19, 19, 11, 11)
  $g.Dispose()
  [Drawing.Icon]::FromHandle($bmp.GetHicon())
}
$icons = @{}; foreach ($c in 'green', 'grey', 'red') { $icons[$c] = Make-Icon $c }

$tray = New-Object Windows.Forms.NotifyIcon
$tray.Icon = $icons.grey; $tray.Text = 'Phone Deck'; $tray.Visible = $true
$menu = New-Object Windows.Forms.ContextMenuStrip
$status = $menu.Items.Add('Phone Deck'); $status.Enabled = $false
[void]$menu.Items.Add('-')
$send = { param($word) $out.WriteLine($word); $out.Flush() }
($menu.Items.Add('Settings...')).add_Click({ & $send 'settings' })
($menu.Items.Add('Pair a phone...')).add_Click({ & $send 'pair' })
($menu.Items.Add('Restart Phone Deck')).add_Click({ & $send 'restart' })
($menu.Items.Add('Open log')).add_Click({ & $send 'log' })
[void]$menu.Items.Add('-')
($menu.Items.Add('Quit Phone Deck')).add_Click({
  $r = [Windows.Forms.MessageBox]::Show('Quit Phone Deck? Your phone will not be able to reach this PC until you start it again or sign in again.', 'Phone Deck', 'OKCancel', 'Question')
  if ($r -eq 'OK') { & $send 'quit' }
})
$tray.ContextMenuStrip = $menu
$tray.add_MouseClick({ param($s, $e) if ($e.Button -eq 'Left') { & $send 'settings' } })

# read Phone Deck's lines without blocking the icon's message loop
# (not [Console]::In: its ReadLineAsync secretly waits, which froze the menu until Phone Deck wrote a line)
$in = New-Object IO.StreamReader ([Console]::OpenStandardInput())
$pending = $in.ReadLineAsync()
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 200
$timer.add_Tick({
  while ($pending.IsCompleted) {
    $line = $pending.Result
    if ($null -eq $line) { $timer.Stop(); $tray.Visible = $false; $tray.Dispose(); [Windows.Forms.Application]::Exit(); return }
    if ($line -match '^state (\w+) (.*)$') {
      if ($icons.ContainsKey($Matches[1])) { $tray.Icon = $icons[$Matches[1]] }
      $t = $Matches[2]; $status.Text = $t
      $tray.Text = if ($t.Length -gt 63) { $t.Substring(0, 63) } else { $t } # Windows limit
    } elseif ($line -match '^note ([^|]*)\|(.*)$') {
      $tray.ShowBalloonTip(5000, $Matches[1], $Matches[2], 'Info')
    }
    $pending = $in.ReadLineAsync()
  }
})
$timer.Start()
[Windows.Forms.Application]::Run()
