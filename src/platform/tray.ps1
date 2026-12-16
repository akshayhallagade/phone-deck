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

# The menu in the Phone Deck app's look: dark navy, blue highlight, rounded corners, small icons.
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System; using System.Drawing; using System.Drawing.Drawing2D; using System.Windows.Forms; using System.Runtime.InteropServices;
public class DeckMenuRenderer : ToolStripProfessionalRenderer {
  public static readonly Color Bg = Color.FromArgb(19, 26, 38), Hover = Color.FromArgb(30, 44, 70), Line = Color.FromArgb(34, 44, 61),
    Text = Color.FromArgb(232, 237, 245), Dim = Color.FromArgb(139, 150, 168), Red = Color.FromArgb(248, 113, 113);
  public DeckMenuRenderer() : base(new DeckColors()) { RoundedEdges = false; }
  protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e) { e.Graphics.Clear(Bg); }
  protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e) { using (var p = new Pen(Line)) e.Graphics.DrawRectangle(p, 0, 0, e.ToolStrip.Width - 1, e.ToolStrip.Height - 1); }
  protected override void OnRenderImageMargin(ToolStripRenderEventArgs e) { }
  protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e) {
    if (!e.Item.Selected || !e.Item.Enabled || (e.Item.Tag as string) == "header") return;
    var g = e.Graphics; g.SmoothingMode = SmoothingMode.AntiAlias;
    var r = new Rectangle(6, 1, e.Item.Width - 12, e.Item.Height - 2);
    using (var path = Round(r, 6)) using (var b = new SolidBrush(Hover)) g.FillPath(b, path);
    using (var b = new SolidBrush(Color.FromArgb(59, 130, 246))) g.FillRectangle(b, 7, r.Top + 6, 3, r.Height - 12);
  }
  protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e) { using (var p = new Pen(Line)) e.Graphics.DrawLine(p, 12, e.Item.Height / 2, e.Item.Width - 12, e.Item.Height / 2); }
  protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e) {
    e.TextColor = !e.Item.Enabled || (e.Item.Tag as string) == "header" ? Dim : (e.Item.Tag as string) == "danger" ? Red : Text;
    base.OnRenderItemText(e);
  }
  static GraphicsPath Round(Rectangle r, int d) { var p = new GraphicsPath(); p.AddArc(r.X, r.Y, d, d, 180, 90); p.AddArc(r.Right - d, r.Y, d, d, 270, 90); p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90); p.AddArc(r.X, r.Bottom - d, d, d, 90, 90); p.CloseFigure(); return p; }
  // an icon from Windows' own icon font (Segoe Fluent Icons on Windows 11, Segoe MDL2 Assets on 10)
  public static Image Glyph(string ch, Color c) {
    var bmp = new Bitmap(20, 20); using (var g = Graphics.FromImage(bmp)) {
      g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
      var fam = Array.Exists(System.Drawing.FontFamily.Families, f => f.Name == "Segoe Fluent Icons") ? "Segoe Fluent Icons" : "Segoe MDL2 Assets";
      using (var f = new Font(fam, 12f, GraphicsUnit.Point)) using (var b = new SolidBrush(c)) {
        var sz = g.MeasureString(ch, f); g.DrawString(ch, f, b, (20 - sz.Width) / 2 + 1, (20 - sz.Height) / 2 + 1); } }
    return bmp;
  }
  public static Image Dot(Color c) { var bmp = new Bitmap(20, 20); using (var g = Graphics.FromImage(bmp)) { g.SmoothingMode = SmoothingMode.AntiAlias; using (var b = new SolidBrush(c)) g.FillEllipse(b, 6, 6, 8, 8); } return bmp; }
  [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr h, int a, ref int v, int s);
  public static void Rounded(IntPtr h) { int round = 2; DwmSetWindowAttribute(h, 33, ref round, 4); }
}
public class DeckColors : ProfessionalColorTable {
  public override Color ToolStripDropDownBackground { get { return DeckMenuRenderer.Bg; } }
  public override Color MenuBorder { get { return DeckMenuRenderer.Line; } }
}
'@

$tray = New-Object Windows.Forms.NotifyIcon
$tray.Icon = $icons.grey; $tray.Text = 'Phone Deck'; $tray.Visible = $true
$menu = New-Object Windows.Forms.ContextMenuStrip
$menu.Renderer = New-Object DeckMenuRenderer
$menu.Font = New-Object Drawing.Font('Segoe UI', 9.5)
$menu.ShowImageMargin = $true; $menu.Padding = New-Object Windows.Forms.Padding(0, 6, 0, 6)
$menu.add_Opening({ [DeckMenuRenderer]::Rounded($menu.Handle) })
$blue = [Drawing.Color]::FromArgb(96, 165, 250); $dim = [Drawing.Color]::FromArgb(139, 150, 168)
$dots = @{ green = [DeckMenuRenderer]::Dot([Drawing.Color]::FromArgb(74, 222, 128)); grey = [DeckMenuRenderer]::Dot($dim); red = [DeckMenuRenderer]::Dot([Drawing.Color]::FromArgb(248, 113, 113)) }
function Add-Item($text, $glyph, $color) {
  $i = New-Object Windows.Forms.ToolStripMenuItem $text
  if ($glyph) { $i.Image = [DeckMenuRenderer]::Glyph($glyph, $color) }
  $i.Padding = New-Object Windows.Forms.Padding(4, 5, 4, 5)
  [void]$menu.Items.Add($i); $i
}
$status = Add-Item 'Phone Deck' $null $null; $status.Tag = 'header'; $status.Image = $dots.grey  # not disabled: Windows would grey out the coloured dot
[void]$menu.Items.Add((New-Object Windows.Forms.ToolStripSeparator))
$send = { param($word) $out.WriteLine($word); $out.Flush() }
(Add-Item 'Settings' ([string][char]0xE713) $blue).add_Click({ & $send 'settings' })
(Add-Item 'Pair a phone' ([string][char]0xE8EA) $blue).add_Click({ & $send 'pair' })
(Add-Item 'Restart Phone Deck' ([string][char]0xE72C) $blue).add_Click({ & $send 'restart' })
(Add-Item 'Open log' ([string][char]0xE8A5) $blue).add_Click({ & $send 'log' })
[void]$menu.Items.Add((New-Object Windows.Forms.ToolStripSeparator))
$quit = Add-Item 'Quit Phone Deck' ([string][char]0xE7E8) ([Drawing.Color]::FromArgb(248, 113, 113)); $quit.Tag = 'danger'
$quit.add_Click({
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
      $t = $Matches[2]; $status.Text = $t; if ($dots.ContainsKey($Matches[1])) { $status.Image = $dots[$Matches[1]] }
      $tray.Text = if ($t.Length -gt 63) { $t.Substring(0, 63) } else { $t } # Windows limit
    } elseif ($line -match '^note ([^|]*)\|(.*)$') {
      $tray.ShowBalloonTip(5000, $Matches[1], $Matches[2], 'Info')
    }
    $pending = $in.ReadLineAsync()
  }
})
$timer.Start()
[Windows.Forms.Application]::Run()
