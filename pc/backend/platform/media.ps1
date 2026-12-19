# Phone Deck media helper (Windows PowerShell 5.1). Reads and controls the "now playing"
# session Windows shows in its volume flyout (Spotify, Chrome/YouTube, VLC...).
# Same line protocol as winhub.ps1:   <id> <command> [args]  ->  <id> ok <json> | <id> err <msg>
#   state                     current session: app, title, artist, album, playing, position, duration, shuffle, repeat
#   art                       album art of the current session as a data: URL ("" when none)
#   play | pause | toggle | next | prev
#   seek <seconds> | shuffle <0|1> | repeat <0|1|2>
#   list                      every session Windows knows (one per app/tab), same fields + idx
#   on <idx> <app> <op> [arg] run one of the commands above on session idx (checked against app)
#   artof <idx>               album art of session idx

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Media.MediaPlaybackAutoRepeatMode, Windows.Media, ContentType = WindowsRuntime]

$asTaskOp = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1

function Await($op, [Type]$type) {
  $task = $asTaskOp.MakeGenericMethod($type).Invoke($null, @($op))
  if (-not $task.Wait(4000)) { throw 'Windows did not answer in time' }
  return $task.Result
}

$Mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])

# Windows' "current" session can be a paused browser tab, so prefer whatever is really playing.
function Pick-Session {
  $spotify = $null
  foreach ($s in $Mgr.GetSessions()) {
    if ($s.GetPlaybackInfo().PlaybackStatus -eq [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionPlaybackStatus]::Playing) { return $s }
    if (-not $spotify -and $s.SourceAppUserModelId -match 'spotify') { $spotify = $s }
  }
  if ($spotify) { return $spotify }
  return $Mgr.GetCurrentSession()
}

function Session {
  $s = Pick-Session
  if (-not $s) { throw 'Nothing is playing' }
  return $s
}

function State-Of($s, $idx) {
  $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $pb = $s.GetPlaybackInfo()
  $tl = $s.GetTimelineProperties()
  $playing = $pb.PlaybackStatus -eq [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionPlaybackStatus]::Playing
  $pos = $tl.Position.TotalSeconds
  if ($playing -and $tl.LastUpdatedTime.Year -gt 2000) {
    $pos += ([DateTimeOffset]::Now - $tl.LastUpdatedTime).TotalSeconds
  }
  $dur = ($tl.EndTime - $tl.StartTime).TotalSeconds
  if ($dur -gt 0 -and $pos -gt $dur) { $pos = $dur }
  $app = $s.SourceAppUserModelId -replace '\.exe$', ''
  $c = $pb.Controls
  return [ordered]@{
    idx = $idx; aumid = $s.SourceAppUserModelId
    app = $app; title = $p.Title; artist = $p.Artist; album = $p.AlbumTitle
    playing = $playing; position = [Math]::Round([Math]::Max(0, $pos), 1); duration = [Math]::Round([Math]::Max(0, $dur), 1)
    shuffle = [bool]$pb.IsShuffleActive; repeat = [int]$pb.AutoRepeatMode
    canSeek = [bool]$c.IsPlaybackPositionEnabled; canNext = [bool]$c.IsNextEnabled; canPrev = [bool]$c.IsPreviousEnabled
    canShuffle = [bool]$c.IsShuffleEnabled; canRepeat = [bool]$c.IsRepeatEnabled
    hasArt = [bool]$p.Thumbnail
  }
}

function Get-State {
  $s = Pick-Session
  if (-not $s) { return '{"none":true}' }
  $all = @($Mgr.GetSessions())
  $idx = [Array]::IndexOf($all, $s)
  return ConvertTo-Json -InputObject (State-Of $s $idx) -Compress
}

function Get-List {
  $all = @($Mgr.GetSessions())
  $out = New-Object System.Collections.ArrayList
  for ($i = 0; $i -lt $all.Count; $i++) {
    try { $null = $out.Add((State-Of $all[$i] $i)) } catch { }
  }
  if ($out.Count -eq 0) { return '[]' }
  return ConvertTo-Json -InputObject @($out) -Compress -Depth 3
}

# Session idx, if it still belongs to app; otherwise the first session of that app.
function Session-At($idx, $app) {
  $all = @($Mgr.GetSessions())
  $i = [int]$idx
  if ($i -ge 0 -and $i -lt $all.Count -and ($app -eq '-' -or $all[$i].SourceAppUserModelId -eq $app)) { return $all[$i] }
  foreach ($s in $all) { if ($s.SourceAppUserModelId -eq $app) { return $s } }
  throw 'That player is gone'
}

function Art-Of($s) {
  $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  if (-not $p.Thumbnail) { return '""' }
  $ras = Await ($p.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
  # PowerShell 5.1 cannot match the raw COM stream to this overload itself, so call it by reflection.
  $stream = [System.IO.WindowsRuntimeStreamExtensions].GetMethod('AsStreamForRead', [Type[]]@([Windows.Storage.Streams.IInputStream, Windows.Storage.Streams, ContentType = WindowsRuntime])).Invoke($null, @($ras))
  $ms = New-Object System.IO.MemoryStream
  $stream.CopyTo($ms)
  $stream.Dispose()
  $type = $ras.ContentType; if (-not $type) { $type = 'image/png' }
  return '"data:' + $type + ';base64,' + [Convert]::ToBase64String($ms.ToArray()) + '"'
}

function Op($s, $cmd, $arg) {
  switch ($cmd) {
    'play'    { return Ok ($s.TryPlayAsync()) }
    'pause'   { return Ok ($s.TryPauseAsync()) }
    'toggle'  { return Ok ($s.TryTogglePlayPauseAsync()) }
    'next'    { return Ok ($s.TrySkipNextAsync()) }
    'prev'    { return Ok ($s.TrySkipPreviousAsync()) }
    'seek'    { return Ok ($s.TryChangePlaybackPositionAsync([long]([double]$arg * 10000000))) }
    'shuffle' { return Ok ($s.TryChangeShuffleActiveAsync($arg -eq '1')) }
    'repeat'  { return Ok ($s.TryChangeAutoRepeatModeAsync([Windows.Media.MediaPlaybackAutoRepeatMode][int]$arg)) }
  }
  throw "Unknown command $cmd"
}

function Get-Art { return Art-Of (Session) }

function Ok($op) { $null = Await $op ([bool]); return '"ok"' }

Write-Output 'ready'
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  $parts = $line.Trim() -split ' '
  if ($parts.Count -lt 2) { continue }
  $id = $parts[0]; $cmd = $parts[1]; $arg = if ($parts.Count -gt 2) { $parts[2] } else { '' }
  try {
    $res = switch ($cmd) {
      'ping'    { '"pong"' }
      'state'   { Get-State }
      'art'     { Get-Art }
      'list'    { Get-List }
      'artof'   { Art-Of (Session-At $arg '-') }
      'on'      {
        $a4 = if ($parts.Count -gt 4) { $parts[4] } else { '' }
        $a5 = if ($parts.Count -gt 5) { $parts[5] } else { '' }
        Op (Session-At $arg $parts[3]) $a4 $a5
      }
      default   { Op (Session) $cmd $arg }
    }
    [Console]::Out.WriteLine("$id ok $res")
  } catch {
    $msg = $_.Exception.Message -replace '[\r\n]+', ' '
    [Console]::Out.WriteLine("$id err $msg")
  }
  [Console]::Out.Flush()
}
