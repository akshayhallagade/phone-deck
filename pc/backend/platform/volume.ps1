# Phone Deck: read or set the Windows master volume (Core Audio).
# Usage: volume.ps1 get   |   volume.ps1 set 0-100   |   volume.ps1 mute|unmute   |   volume.ps1 mic|micmute|micunmute (the microphone)
# Prints "<level 0-100> <muted 0|1>". Windows PowerShell 5.1 compatible.
param([string]$op = 'get', [int]$level = -1)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
  int j();
  int GetMasterVolumeLevelScalar(out float pfLevel);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
  int GetMute(out bool pbMute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int clsCtx, int activationParams, out IAudioEndpointVolume aev); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObject { }
public class PhoneDeckAudio {
  // flow 0 = speakers, 1 = microphone; role 0 = normal default, 2 = default for calls
  static IAudioEndpointVolume Vol(int flow = 0, int role = 1) {
    IMMDeviceEnumerator en = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
    IMMDevice dev = null;
    Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(flow, role, out dev));
    IAudioEndpointVolume epv = null;
    Guid id = typeof(IAudioEndpointVolume).GUID;
    Marshal.ThrowExceptionForHR(dev.Activate(ref id, 23, 0, out epv));
    return epv;
  }
  public static float Get() { float v = -1; Marshal.ThrowExceptionForHR(Vol().GetMasterVolumeLevelScalar(out v)); return v; }
  public static void Set(float v) { Marshal.ThrowExceptionForHR(Vol().SetMasterVolumeLevelScalar(v, Guid.Empty)); }
  public static bool Muted() { bool m; Marshal.ThrowExceptionForHR(Vol().GetMute(out m)); return m; }
  public static void Mute(bool m) { Marshal.ThrowExceptionForHR(Vol().SetMute(m, Guid.Empty)); }
  public static bool MicMuted() { bool m; Marshal.ThrowExceptionForHR(Vol(1, 0).GetMute(out m)); return m; }
  // mute both the normal microphone and the one set for calls (often the same one)
  public static void MicMute(bool m) { Marshal.ThrowExceptionForHR(Vol(1, 0).SetMute(m, Guid.Empty)); try { Vol(1, 2).SetMute(m, Guid.Empty); } catch { } }
}
'@
try {
  if ($op -like 'mic*') {
    if ($op -eq 'micmute') { [PhoneDeckAudio]::MicMute($true) } elseif ($op -eq 'micunmute') { [PhoneDeckAudio]::MicMute($false) }
    $m = 0; if ([PhoneDeckAudio]::MicMuted()) { $m = 1 }
    Write-Output "mic $m"; exit 0
  }
  if ($op -eq 'set' -and $level -ge 0) {
    if ($level -gt 100) { $level = 100 }
    [PhoneDeckAudio]::Set([single]($level / 100.0))
    if ($level -gt 0 -and [PhoneDeckAudio]::Muted()) { [PhoneDeckAudio]::Mute($false) }
  } elseif ($op -eq 'mute') { [PhoneDeckAudio]::Mute($true) }
  elseif ($op -eq 'unmute') { [PhoneDeckAudio]::Mute($false) }
  $v = [int][Math]::Round([PhoneDeckAudio]::Get() * 100)
  $m = 0; if ([PhoneDeckAudio]::Muted()) { $m = 1 }
  Write-Output "$v $m"
} catch {
  Write-Output ("err " + $_.Exception.Message)
  exit 1
}
