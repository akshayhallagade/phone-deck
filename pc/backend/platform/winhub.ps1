# Phone Deck hub helper (Windows PowerShell 5.1). Started once by the agent and kept running.
# One request per line on stdin:   <id> <command> [args...]
# One reply per line on stdout:    <id> ok <json>   |   <id> err <message>
#
# Commands
#   stats                         cpu / ram / network / disk / top processes
#   vol | volset <0-100> | mute <0|1>        master volume of the default output
#   sessions                      per-app audio sessions (grouped by process name)
#   appvol <0-100> <name>  | appmute <0|1> <name>
#   monitors                      screens with work areas, DDC/CI and laptop (WMI) brightness
#   bri <0-100> <device>  | con <0-100> <device>   (device = \\.\DISPLAY1 ...)
#   windows                       visible top-level windows with their screen
#   qstate | qbt | qbton | qhotspot <0|1>    quick settings (backend/platform/quick.ps1)
#   focus <hwnd> | tomon <hwnd|0> <device> | place <hwnd|0> <device|-> <x> <y> <w> <h>  (fractions x1000)
#   max <hwnd|0> | min <hwnd|0> | minall | swap <deviceA> <deviceB>
#   thumb|shot <x> <y> <w> <h>   small JPEG of a screen | full PNG saved to Pictures\Phone Deck
#   dstate | night <0|1> | dark <0|1> | awake <0|1> | lock | scale (opens display settings)
#   apps | launch <base64 AppID>  Start menu apps with icons (cached in iconcache) | open one
#   ping

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Text;

// ------------------------------------------------------------------ Core Audio interfaces
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPdEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float fLevel, ref Guid ctx);
  int j();
  int GetMasterVolumeLevelScalar(out float pfLevel);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid ctx);
  int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPdMMDevice { int Activate(ref Guid id, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPdMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IPdMMDevice endpoint); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class PdMMDeviceEnumerator { }

[Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPdSessionManager2 {
  int GetAudioSessionControl(IntPtr a, int b, out IntPtr c);
  int GetSimpleAudioVolume(IntPtr a, int b, out IntPtr c);
  int GetSessionEnumerator(out IPdSessionEnumerator e);
}
[Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPdSessionEnumerator { int GetCount(out int n); int GetSession(int i, out IPdSessionControl2 s); }
[Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPdSessionControl2 {
  int GetState(out int state);
  int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
  int SetDisplayName(IntPtr a, IntPtr b);
  int GetIconPath(out IntPtr p);
  int SetIconPath(IntPtr a, IntPtr b);
  int GetGroupingParam(out Guid g);
  int SetGroupingParam(IntPtr a, IntPtr b);
  int RegisterAudioSessionNotification(IntPtr a);
  int UnregisterAudioSessionNotification(IntPtr a);
  int GetSessionIdentifier(out IntPtr s);
  int GetSessionInstanceIdentifier(out IntPtr s);
  int GetProcessId(out uint pid);
  [PreserveSig] int IsSystemSoundsSession();
}
[Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPdSimpleVolume {
  int SetMasterVolume(float level, ref Guid ctx);
  int GetMasterVolume(out float level);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
  int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}
[Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPdMeter { int GetPeakValue(out float peak); }

public static class PdJson {
  public static string S(string s) {
    if (s == null) return "null";
    StringBuilder b = new StringBuilder("\"");
    foreach (char c in s) {
      if (c == '"') b.Append("\\\""); else if (c == '\\') b.Append("\\\\");
      else if (c < 0x20) b.Append("\\u").Append(((int)c).ToString("x4"));
      else b.Append(c);
    }
    return b.Append('"').ToString();
  }
  public static string N(double d) { return Math.Round(d, 1).ToString(CultureInfo.InvariantCulture); }
  public static string B(bool b) { return b ? "true" : "false"; }
}

public static class PdHub {
  // ---------------------------------------------------------------- master volume
  static IPdMMDevice Device() {
    IPdMMDeviceEnumerator en = (IPdMMDeviceEnumerator)(new PdMMDeviceEnumerator());
    IPdMMDevice dev;
    Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(0, 1, out dev));
    return dev;
  }
  static IPdEndpointVolume Endpoint() {
    object o; Guid id = typeof(IPdEndpointVolume).GUID;
    Marshal.ThrowExceptionForHR(Device().Activate(ref id, 23, IntPtr.Zero, out o));
    return (IPdEndpointVolume)o;
  }
  public static string Vol() {
    IPdEndpointVolume v = Endpoint(); float l; bool m;
    v.GetMasterVolumeLevelScalar(out l); v.GetMute(out m);
    return "{\"level\":" + (int)Math.Round(l * 100) + ",\"muted\":" + PdJson.B(m) + "}";
  }
  public static string VolSet(int level) {
    IPdEndpointVolume v = Endpoint(); Guid g = Guid.Empty;
    level = Math.Max(0, Math.Min(100, level));
    v.SetMasterVolumeLevelScalar(level / 100f, ref g);
    if (level > 0) v.SetMute(false, ref g);
    return Vol();
  }
  public static string Mute(bool on) { IPdEndpointVolume v = Endpoint(); Guid g = Guid.Empty; v.SetMute(on, ref g); return Vol(); }

  // ---------------------------------------------------------------- per-app sessions
  class Sess { public string Name; public IPdSimpleVolume Vol; public float Level; public bool Muted; public bool Active; public float Peak; }
  static List<Sess> ListSessions() {
    List<Sess> list = new List<Sess>();
    object o; Guid id = typeof(IPdSessionManager2).GUID;
    Marshal.ThrowExceptionForHR(Device().Activate(ref id, 23, IntPtr.Zero, out o));
    IPdSessionManager2 mgr = (IPdSessionManager2)o;
    IPdSessionEnumerator en; mgr.GetSessionEnumerator(out en);
    int n; en.GetCount(out n);
    for (int i = 0; i < n; i++) {
      IPdSessionControl2 c; en.GetSession(i, out c);
      int state; c.GetState(out state);
      if (state == 2) continue; // expired
      Sess s = new Sess();
      uint pid; c.GetProcessId(out pid);
      if (c.IsSystemSoundsSession() == 0) s.Name = "system";
      else {
        try { s.Name = Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant(); } catch { continue; }
      }
      s.Vol = (IPdSimpleVolume)c;
      s.Vol.GetMasterVolume(out s.Level); s.Vol.GetMute(out s.Muted);
      s.Active = state == 1;
      try { ((IPdMeter)c).GetPeakValue(out s.Peak); } catch { }
      list.Add(s);
    }
    return list;
  }
  public static string Sessions() {
    Dictionary<string, Sess> by = new Dictionary<string, Sess>();
    List<string> order = new List<string>();
    foreach (Sess s in ListSessions()) {
      Sess e;
      if (by.TryGetValue(s.Name, out e)) { e.Active |= s.Active; e.Peak = Math.Max(e.Peak, s.Peak); if (s.Active) { e.Level = s.Level; e.Muted = s.Muted; } }
      else { by[s.Name] = s; order.Add(s.Name); }
    }
    StringBuilder b = new StringBuilder("[");
    foreach (string k in order) {
      Sess s = by[k];
      if (b.Length > 1) b.Append(',');
      b.Append("{\"name\":").Append(PdJson.S(k)).Append(",\"level\":").Append((int)Math.Round(s.Level * 100))
       .Append(",\"muted\":").Append(PdJson.B(s.Muted)).Append(",\"active\":").Append(PdJson.B(s.Active))
       .Append(",\"peak\":").Append(PdJson.N(s.Peak * 100)).Append('}');
    }
    return b.Append(']').ToString();
  }
  public static string AppVol(string name, int level, int mute) {
    Guid g = Guid.Empty; int hit = 0;
    foreach (Sess s in ListSessions()) {
      if (s.Name != name) continue;
      hit++;
      if (level >= 0) s.Vol.SetMasterVolume(Math.Max(0, Math.Min(100, level)) / 100f, ref g);
      if (mute >= 0) s.Vol.SetMute(mute == 1, ref g);
    }
    if (hit == 0) throw new Exception("No audio from " + name);
    return Sessions();
  }

  // ---------------------------------------------------------------- stats
  [StructLayout(LayoutKind.Sequential)] struct FT { public uint lo; public uint hi; public ulong V { get { return ((ulong)hi << 32) | lo; } } }
  [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out FT idle, out FT kernel, out FT user);
  [StructLayout(LayoutKind.Sequential)] class MEMSTAT { public uint len = 64; public uint load; public ulong total; public ulong avail; public ulong tp; public ulong ap; public ulong tv; public ulong av; public ulong ae; }
  [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx([In, Out] MEMSTAT m);
  [StructLayout(LayoutKind.Sequential)] struct POWER { public byte ac, flag, pct, saver; public int left, full; }
  [DllImport("kernel32.dll")] static extern bool GetSystemPowerStatus(out POWER p);
  [DllImport("kernel32.dll")] static extern ulong GetTickCount64();

  static ulong lastIdle, lastTotal; static long lastNetRx = -1, lastNetTx; static DateTime lastAt = DateTime.MinValue;
  static PerformanceCounter diskIdle, diskRd, diskWr; static bool diskTried;
  static Dictionary<int, double> lastCpu = new Dictionary<int, double>();

  public static string Stats() {
    DateTime now = DateTime.UtcNow;
    double secs = lastAt == DateTime.MinValue ? 0 : (now - lastAt).TotalSeconds;
    lastAt = now;

    FT fi, fk, fu; GetSystemTimes(out fi, out fk, out fu);
    ulong total = fk.V + fu.V, idle = fi.V;
    double cpu = 0;
    if (lastTotal > 0 && total > lastTotal) cpu = 100.0 * (1 - (double)(idle - lastIdle) / (total - lastTotal));
    lastIdle = idle; lastTotal = total;

    MEMSTAT m = new MEMSTAT(); m.len = (uint)Marshal.SizeOf(typeof(MEMSTAT)); GlobalMemoryStatusEx(m);
    double gb = 1024.0 * 1024 * 1024;

    long rx = 0, tx = 0;
    try {
      foreach (NetworkInterface ni in NetworkInterface.GetAllNetworkInterfaces()) {
        if (ni.OperationalStatus != OperationalStatus.Up || ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
        IPv4InterfaceStatistics st = ni.GetIPv4Statistics();
        rx += st.BytesReceived; tx += st.BytesSent;
      }
    } catch { }
    double rxs = 0, txs = 0;
    if (lastNetRx >= 0 && secs > 0) { rxs = Math.Max(0, (rx - lastNetRx) / secs); txs = Math.Max(0, (tx - lastNetTx) / secs); }
    lastNetRx = rx; lastNetTx = tx;

    double disk = -1;
    if (!diskTried) {
      diskTried = true;
      try { diskIdle = new PerformanceCounter("PhysicalDisk", "% Idle Time", "_Total"); diskIdle.NextValue(); } catch { diskIdle = null; }
      try { diskRd = new PerformanceCounter("PhysicalDisk", "Disk Read Bytes/sec", "_Total"); diskRd.NextValue(); diskWr = new PerformanceCounter("PhysicalDisk", "Disk Write Bytes/sec", "_Total"); diskWr.NextValue(); } catch { diskRd = null; diskWr = null; }
    }
    double drd = -1, dwr = -1;
    if (diskRd != null) { try { drd = diskRd.NextValue(); dwr = diskWr.NextValue(); } catch { } }
    if (diskIdle != null) { try { disk = Math.Max(0, Math.Min(100, 100 - diskIdle.NextValue())); } catch { } }

    // top processes by CPU since the last call, grouped by name
    Dictionary<string, double> byName = new Dictionary<string, double>();
    Dictionary<int, double> seen = new Dictionary<int, double>();
    Dictionary<string, long> mem = new Dictionary<string, long>(); // memory per program, so quiet programs still rank
    foreach (Process p in Process.GetProcesses()) {
      try {
        if (p.Id == 0) continue;
        long ws; mem.TryGetValue(p.ProcessName, out ws); mem[p.ProcessName] = ws + p.WorkingSet64;
        if (!byName.ContainsKey(p.ProcessName)) byName[p.ProcessName] = 0;
        double t = p.TotalProcessorTime.TotalSeconds;
        seen[p.Id] = t;
        double prev;
        if (secs > 0 && lastCpu.TryGetValue(p.Id, out prev) && t > prev) {
          double d; byName.TryGetValue(p.ProcessName, out d);
          byName[p.ProcessName] = d + (t - prev);
        }
      } catch { }
      finally { p.Dispose(); }
    }
    lastCpu = seen;
    List<KeyValuePair<string, double>> top = new List<KeyValuePair<string, double>>(byName);
    // busiest first; programs using about no CPU are ordered by memory instead
    top.RemoveAll(delegate (KeyValuePair<string, double> k) { return k.Key == "Idle" || k.Key == "System" || k.Key == "Memory Compression" || k.Key == "Registry"; });
    top.Sort(delegate (KeyValuePair<string, double> a, KeyValuePair<string, double> b2) {
      double ca = secs > 0 ? a.Value / secs : 0, cb = secs > 0 ? b2.Value / secs : 0;
      if (Math.Abs(ca - cb) > 0.002) return cb.CompareTo(ca);
      return mem[b2.Key].CompareTo(mem[a.Key]);
    });

    StringBuilder b = new StringBuilder("{");
    b.Append("\"cpu\":").Append(PdJson.N(Math.Max(0, Math.Min(100, cpu))));
    b.Append(",\"ram\":").Append(PdJson.N((m.total - m.avail) / gb)).Append(",\"ramTotal\":").Append(PdJson.N(m.total / gb));
    b.Append(",\"rx\":").Append((long)rxs).Append(",\"tx\":").Append((long)txs);
    b.Append(",\"disk\":").Append(PdJson.N(disk)).Append(",\"drd\":").Append((long)drd).Append(",\"dwr\":").Append((long)dwr);
    POWER pw; if (GetSystemPowerStatus(out pw) && pw.flag != 128 && pw.pct <= 100) // 128 = no battery
      b.Append(",\"bat\":").Append(pw.pct).Append(",\"ac\":").Append(PdJson.B(pw.ac == 1)).Append(",\"batLeft\":").Append(pw.left);
    b.Append(",\"up\":").Append(GetTickCount64() / 1000);
    b.Append(",\"top\":[");
    int cores = Environment.ProcessorCount;
    for (int i = 0; i < Math.Min(10, top.Count); i++) {
      if (i > 0) b.Append(',');
      double pct = secs > 0 ? 100.0 * top[i].Value / (secs * cores) : 0;
      b.Append("{\"name\":").Append(PdJson.S(top[i].Key)).Append(",\"cpu\":").Append(PdJson.N(pct)).Append(",\"mb\":").Append(mem[top[i].Key] / 1048576).Append('}');
    }
    return b.Append("]}").ToString();
  }

  // ---------------------------------------------------------------- monitors
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct MONITORINFOEX { public int cb; public RECT rc; public RECT work; public uint flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dev; }
  delegate bool MonEnum(IntPtr h, IntPtr dc, ref RECT r, IntPtr d);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonEnum cb, IntPtr d);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr h, ref MONITORINFOEX mi);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct PHYS { public IntPtr h; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string desc; }
  [DllImport("dxva2.dll")] static extern bool GetNumberOfPhysicalMonitorsFromHMONITOR(IntPtr h, out uint n);
  [DllImport("dxva2.dll")] static extern bool GetPhysicalMonitorsFromHMONITOR(IntPtr h, uint n, [Out] PHYS[] arr);
  [DllImport("dxva2.dll")] static extern bool DestroyPhysicalMonitors(uint n, PHYS[] arr);
  [DllImport("dxva2.dll")] static extern bool GetVCPFeatureAndVCPFeatureReply(IntPtr h, byte code, IntPtr type, out uint cur, out uint max);
  [DllImport("dxva2.dll")] static extern bool SetVCPFeature(IntPtr h, byte code, uint val);

  public class Mon { public IntPtr H; public string Dev; public RECT Rc, Work; public bool Primary; public PHYS[] Phys; public string Desc = ""; }
  static List<Mon> mons = new List<Mon>();

  public static List<Mon> Monitors(bool reopen) {
    if (!reopen && mons.Count > 0) return mons;
    foreach (Mon old in mons) if (old.Phys != null) { try { DestroyPhysicalMonitors((uint)old.Phys.Length, old.Phys); } catch { } }
    List<Mon> list = new List<Mon>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate (IntPtr h, IntPtr dc, ref RECT r, IntPtr d) {
      MONITORINFOEX mi = new MONITORINFOEX(); mi.cb = Marshal.SizeOf(typeof(MONITORINFOEX));
      GetMonitorInfo(h, ref mi);
      Mon m = new Mon(); m.H = h; m.Dev = mi.dev; m.Rc = mi.rc; m.Work = mi.work; m.Primary = (mi.flags & 1) != 0;
      uint n;
      if (GetNumberOfPhysicalMonitorsFromHMONITOR(h, out n) && n > 0) {
        PHYS[] arr = new PHYS[n];
        if (GetPhysicalMonitorsFromHMONITOR(h, n, arr)) { m.Phys = arr; m.Desc = arr[0].desc; }
      }
      list.Add(m);
      return true;
    }, IntPtr.Zero);
    mons = list;
    return mons;
  }
  static Mon FindMon(string dev) {
    foreach (Mon m in Monitors(false)) if (string.Equals(m.Dev, dev, StringComparison.OrdinalIgnoreCase)) {
      // the saved handle may be stale (sleep, screen change): refresh its area, or re-read all screens below
      MONITORINFOEX mi = new MONITORINFOEX(); mi.cb = Marshal.SizeOf(typeof(MONITORINFOEX));
      if (GetMonitorInfo(m.H, ref mi) && string.Equals(mi.dev, dev, StringComparison.OrdinalIgnoreCase)) { m.Rc = mi.rc; m.Work = mi.work; return m; }
      break;
    }
    foreach (Mon m in Monitors(true)) if (string.Equals(m.Dev, dev, StringComparison.OrdinalIgnoreCase)) return m;
    throw new Exception("Screen not found: " + dev);
  }
  static int Vcp(Mon m, byte code) {
    if (m.Phys == null) return -1;
    uint cur, max;
    for (int attempt = 0; attempt < 2; attempt++) {
      if (GetVCPFeatureAndVCPFeatureReply(m.Phys[0].h, code, IntPtr.Zero, out cur, out max) && max > 0) return (int)Math.Round(100.0 * cur / max);
      System.Threading.Thread.Sleep(40);
    }
    return -1;
  }
  public static string MonitorsJson() {
    StringBuilder b = new StringBuilder("[");
    foreach (Mon m in Monitors(true)) {
      if (b.Length > 1) b.Append(',');
      int bri = Vcp(m, 0x10), con = bri >= 0 ? Vcp(m, 0x12) : -1;
      b.Append("{\"dev\":").Append(PdJson.S(m.Dev)).Append(",\"desc\":").Append(PdJson.S(m.Desc))
       .Append(",\"primary\":").Append(PdJson.B(m.Primary))
       .Append(",\"x\":").Append(m.Rc.L).Append(",\"y\":").Append(m.Rc.T).Append(",\"w\":").Append(m.Rc.R - m.Rc.L).Append(",\"h\":").Append(m.Rc.B - m.Rc.T)
       .Append(",\"ddc\":").Append(PdJson.B(bri >= 0)).Append(",\"bri\":").Append(bri).Append(",\"con\":").Append(con).Append('}');
    }
    return b.Append(']').ToString();
  }
  // DDC/CI needs ~50 ms between commands; monitors silently drop a write that follows a read
  // too closely. So: remember each screen's max, pause between commands, read back, retry once.
  static Dictionary<string, uint> vcpMax = new Dictionary<string, uint>();
  static bool ReadVcp(Mon m, byte code, out uint cur, out uint max) {
    for (int attempt = 0; attempt < 3; attempt++) {
      if (GetVCPFeatureAndVCPFeatureReply(m.Phys[0].h, code, IntPtr.Zero, out cur, out max) && max > 0) return true;
      System.Threading.Thread.Sleep(60);
    }
    cur = 0; max = 0;
    return false;
  }
  public static string SetVcp(string dev, byte code, int val) {
    Mon m = FindMon(dev);
    if (m.Phys == null) throw new Exception("This screen does not accept DDC/CI");
    string key = dev + "|" + code;
    uint cur, max;
    if (!vcpMax.TryGetValue(key, out max)) {
      if (!ReadVcp(m, code, out cur, out max)) max = 100;
      vcpMax[key] = max;
      System.Threading.Thread.Sleep(60);
    }
    uint v = (uint)Math.Round(Math.Max(0, Math.Min(100, val)) * max / 100.0);
    bool ok = false;
    int got = -1;
    for (int attempt = 0; attempt < 3 && !ok; attempt++) {
      if (attempt > 0) System.Threading.Thread.Sleep(120);
      if (!SetVCPFeature(m.Phys[0].h, code, v)) continue;
      System.Threading.Thread.Sleep(80);
      uint c2, m2;
      if (ReadVcp(m, code, out c2, out m2)) { got = (int)Math.Round(100.0 * c2 / m2); ok = Math.Abs((int)c2 - (int)v) <= 1; }
      else ok = true; // write accepted, screen just does not report back
    }
    if (!ok && got < 0) throw new Exception("The screen did not accept the change. Is DDC/CI on in its menu?");
    if (!ok) throw new Exception("The screen ignored the change (it stays at " + got + "). Turn off auto brightness / eye-care modes in its menu.");
    return "{\"dev\":" + PdJson.S(dev) + ",\"value\":" + (got >= 0 ? got : val) + "}";
  }

  // ---------------------------------------------------------------- windows
  delegate bool WinEnum(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(WinEnum cb, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  public static long Fg() { return GetForegroundWindow().ToInt64(); }
  /** The process id of the window in front. */
  /** Xbox-style controllers (XInput): battery type and level 0-3 for each one connected. */
  [StructLayout(LayoutKind.Sequential)] public struct XB { public byte Type; public byte Level; }
  [DllImport("xinput1_4.dll")] static extern int XInputGetBatteryInformation(int user, byte dev, ref XB b);
  public static string Pads() {
    var s = new System.Text.StringBuilder("[");
    for (int i = 0; i < 4; i++) { XB b = new XB(); if (XInputGetBatteryInformation(i, 0, ref b) == 0 && b.Type != 0) { if (s.Length > 1) s.Append(','); s.Append("{\"n\":" + (i + 1) + ",\"type\":" + b.Type + ",\"level\":" + b.Level + "}"); } }
    return s.Append("]").ToString();
  }
  /** The window in front covers its whole screen (a full-screen game or video). */
  public static bool FgFull() {
    IntPtr h = GetForegroundWindow(); RECT r; if (h == IntPtr.Zero || !GetWindowRect(h, out r)) return false;
    MONITORINFOEX mi = new MONITORINFOEX(); mi.cb = Marshal.SizeOf(typeof(MONITORINFOEX));
    if (!GetMonitorInfo(MonitorFromWindow(h, 2), ref mi)) return false;
    return r.L <= mi.rc.L && r.T <= mi.rc.T && r.R >= mi.rc.R && r.B >= mi.rc.B;
  }
  public static uint FgPid() { uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid); return pid; }
  /** Titles of every visible top-level window, owned ones too (share bars, "is sharing your screen" strips). */
  public static string AllTitles() {
    StringBuilder b = new StringBuilder("[");
    EnumWindows(delegate (IntPtr h, IntPtr p) {
      if (!IsWindowVisible(h)) return true;
      StringBuilder t = new StringBuilder(256); GetWindowText(h, t, 256); if (t.Length == 0) return true;
      if (b.Length > 1) b.Append(','); b.Append("{\"hwnd\":").Append(h.ToInt64()).Append(",\"title\":").Append(PdJson.S(t.ToString())).Append('}');
      return true;
    }, IntPtr.Zero);
    return b.Append(']').ToString();
  }
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint flags);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, IntPtr extra);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT v, int size);
  [DllImport("user32.dll")] static extern IntPtr SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

  public static void Init() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { try { SetProcessDPIAware(); } catch { } }
  }

  public class Win { public IntPtr H; public string App, Title; public RECT R; public bool Max, Min; public Mon M; }
  static string MonOf(IntPtr h) {
    // Ask Windows for the screen's name directly: a cached list can be stale after sleep or a screen change.
    IntPtr hm = MonitorFromWindow(h, 2);
    MONITORINFOEX mi = new MONITORINFOEX(); mi.cb = Marshal.SizeOf(typeof(MONITORINFOEX));
    if (hm != IntPtr.Zero && GetMonitorInfo(hm, ref mi) && !string.IsNullOrEmpty(mi.dev)) return mi.dev;
    foreach (Mon m in Monitors(true)) if (m.Primary) return m.Dev;
    return "";
  }
  public static List<Win> ListWindows() {
    List<Win> list = new List<Win>();
    Monitors(false);
    EnumWindows(delegate (IntPtr h, IntPtr p) {
      if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true;
      int ex = GetWindowLong(h, -20);
      if ((ex & 0x80) != 0) return true; // tool window
      int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      StringBuilder t = new StringBuilder(256); GetWindowText(h, t, 256);
      if (t.Length == 0) return true;
      StringBuilder c = new StringBuilder(128); GetClassName(h, c, 128);
      string cls = c.ToString();
      if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd") return true;
      Win w = new Win(); w.H = h; w.Title = t.ToString();
      uint pid; GetWindowThreadProcessId(h, out pid);
      try { w.App = Process.GetProcessById((int)pid).ProcessName; } catch { w.App = "?"; }
      if (w.App == "TextInputHost" || w.App == "ShellExperienceHost" || w.App == "SearchHost" || w.App == "StartMenuExperienceHost") return true;
      GetWindowRect(h, out w.R); w.Max = IsZoomed(h); w.Min = IsIconic(h);
      IntPtr hm = MonitorFromWindow(h, 2);
      foreach (Mon m in mons) if (m.H == hm) w.M = m;
      if (w.M == null) { foreach (Mon m in Monitors(true)) if (m.H == hm) w.M = m; }
      list.Add(w);
      return true;
    }, IntPtr.Zero);
    return list;
  }
  public static string WindowsJson() {
    IntPtr fg = GetForegroundWindow();
    StringBuilder b = new StringBuilder("[");
    foreach (Win w in ListWindows()) {
      if (b.Length > 1) b.Append(',');
      b.Append("{\"hwnd\":").Append(w.H.ToInt64()).Append(",\"app\":").Append(PdJson.S(w.App)).Append(",\"title\":").Append(PdJson.S(w.Title))
       .Append(",\"mon\":").Append(PdJson.S(w.M == null ? "" : w.M.Dev))
       .Append(",\"x\":").Append(w.R.L).Append(",\"y\":").Append(w.R.T).Append(",\"w\":").Append(w.R.R - w.R.L).Append(",\"h\":").Append(w.R.B - w.R.T)
       .Append(",\"max\":").Append(PdJson.B(w.Max)).Append(",\"min\":").Append(PdJson.B(w.Min)).Append(",\"fg\":").Append(PdJson.B(w.H == fg)).Append('}');
    }
    return b.Append(']').ToString();
  }

  static IntPtr Target(long hwnd) {
    IntPtr h = hwnd == 0 ? GetForegroundWindow() : new IntPtr(hwnd);
    if (h == IntPtr.Zero) throw new Exception("No window is focused");
    return h;
  }
  public static void Focus(long hwnd) {
    IntPtr h = Target(hwnd);
    if (IsIconic(h)) ShowWindow(h, 9);
    keybd_event(0x12, 0, 0, IntPtr.Zero); keybd_event(0x12, 0, 2, IntPtr.Zero); // ALT tap lets us take focus
    SetForegroundWindow(h);
  }
  // Invisible resize borders: GetWindowRect is larger than what you see.
  static RECT Frame(IntPtr h) {
    RECT wr, fr; GetWindowRect(h, out wr);
    RECT pad = new RECT();
    if (DwmGetWindowAttribute(h, 9, out fr, Marshal.SizeOf(typeof(RECT))) == 0) { pad.L = fr.L - wr.L; pad.T = fr.T - wr.T; pad.R = wr.R - fr.R; pad.B = wr.B - fr.B; }
    return pad;
  }
  static void MoveTo(IntPtr h, int x, int y, int w, int hh) {
    RECT pad = Frame(h);
    SetWindowPos(h, IntPtr.Zero, x - pad.L, y - pad.T, w + pad.L + pad.R, hh + pad.T + pad.B, 0x0014);
  }
  /** Place a window at a fraction (x1000) of a screen's work area. dev null = the window's own screen. */
  public static void Place(long hwnd, string dev, int fx, int fy, int fw, int fh) {
    IntPtr h = Target(hwnd);
    Mon m = string.IsNullOrEmpty(dev) ? FindMon(MonOf(h)) : FindMon(dev); // PowerShell turns $null into "" for string arguments
    if (IsZoomed(h) || IsIconic(h)) ShowWindow(h, 9);
    int ww = m.Work.R - m.Work.L, wh = m.Work.B - m.Work.T;
    int x = m.Work.L + ww * fx / 1000, y = m.Work.T + wh * fy / 1000, w = ww * fw / 1000, hh = wh * fh / 1000;
    MoveTo(h, x, y, w, hh);
    MoveTo(h, x, y, w, hh); // second pass after a DPI change between screens
    Focus(h.ToInt64());
  }
  public static void ToMon(long hwnd, string dev) {
    IntPtr h = Target(hwnd);
    Mon to = FindMon(dev);
    string fromDev = MonOf(h);
    if (string.Equals(fromDev, to.Dev, StringComparison.OrdinalIgnoreCase)) return;
    Mon from = FindMon(fromDev);
    bool wasMax = IsZoomed(h);
    if (wasMax || IsIconic(h)) ShowWindow(h, 9);
    RECT r; GetWindowRect(h, out r);
    double fx = (double)(r.L - from.Work.L) / Math.Max(1, from.Work.R - from.Work.L), fy = (double)(r.T - from.Work.T) / Math.Max(1, from.Work.B - from.Work.T);
    double fw = (double)(r.R - r.L) / Math.Max(1, from.Work.R - from.Work.L), fh = (double)(r.B - r.T) / Math.Max(1, from.Work.B - from.Work.T);
    fw = Math.Min(1, fw); fh = Math.Min(1, fh);
    fx = Math.Max(0, Math.Min(1 - fw, fx)); fy = Math.Max(0, Math.Min(1 - fh, fy));
    int tw = to.Work.R - to.Work.L, th = to.Work.B - to.Work.T;
    int x = to.Work.L + (int)(fx * tw), y = to.Work.T + (int)(fy * th), w = (int)(fw * tw), hh = (int)(fh * th);
    SetWindowPos(h, IntPtr.Zero, x, y, w, hh, 0x0014);
    SetWindowPos(h, IntPtr.Zero, x, y, w, hh, 0x0014);
    if (wasMax) ShowWindow(h, 3);
  }
  public static void Max(long hwnd) { IntPtr h = Target(hwnd); ShowWindow(h, IsZoomed(h) ? 9 : 3); }
  public static void Min(long hwnd) { ShowWindow(Target(hwnd), 6); }
  public static void Maximize(long hwnd) { ShowWindow(Target(hwnd), 3); }
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  // Same as clicking the window's X: the app may still ask to save first.
  public static void Close(long hwnd) { if (hwnd == 0) throw new Exception("No window"); PostMessage(new IntPtr(hwnd), 0x10, IntPtr.Zero, IntPtr.Zero); }
  // Put a window back exactly where a saved workspace had it (outer rect, as WindowsJson reports it).
  public static void SetRect(long hwnd, int x, int y, int w, int hh) {
    IntPtr h = Target(hwnd);
    if (IsZoomed(h) || IsIconic(h)) ShowWindow(h, 9);
    SetWindowPos(h, IntPtr.Zero, x, y, w, hh, 0x0014);
  }
  public static void Swap(string a, string b) {
    Mon ma = FindMon(a), mb = FindMon(b);
    List<Win> all = ListWindows();
    foreach (Win w in all) {
      if (w.Min || w.M == null) continue;
      if (w.M.H == ma.H) ToMon(w.H.ToInt64(), mb.Dev);
      else if (w.M.H == mb.H) ToMon(w.H.ToInt64(), ma.Dev);
    }
  }
}
'@

[PdHub]::Init()

# Laptop panel brightness (WMI). Only internal panels answer this.
function Get-WmiBrightness {
  try {
    $b = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction Stop | Select-Object -First 1
    if ($b) { return [int]$b.CurrentBrightness }
  } catch { }
  return -1
}
function Set-WmiBrightness([int]$level) {
  $m = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Select-Object -First 1
  if (-not $m) { throw 'No laptop screen brightness control found' }
  Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]1; Brightness = [byte]$level } | Out-Null
}
function Get-MonitorNames {
  $out = @()
  try {
    foreach ($id in Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorID -ErrorAction Stop) {
      $name = -join ($id.UserFriendlyName | Where-Object { $_ -ne 0 } | ForEach-Object { [char]$_ })
      $mfr = -join ($id.ManufacturerName | Where-Object { $_ -ne 0 } | ForEach-Object { [char]$_ })
      $out += @{ name = $name; mfr = $mfr; instance = $id.InstanceName }
    }
  } catch { }
  return $out
}

# Screens, plus which one is the laptop panel and the monitor names from EDID.
function Get-Monitors {
  $mons = @(([PdHub]::MonitorsJson() | ConvertFrom-Json) | ForEach-Object { $_ })
  $wmiBri = Get-WmiBrightness
  $internal = $null
  try { $internal = (Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction Stop | Select-Object -First 1).InstanceName } catch { }
  $names = @(Get-MonitorNames)
  $external = @($names | Where-Object { -not $internal -or $_.instance -ne $internal })
  $ei = 0
  foreach ($m in $mons) {
    $m | Add-Member -NotePropertyName laptop -NotePropertyValue $false
    $m | Add-Member -NotePropertyName name -NotePropertyValue ''
    if (-not $m.ddc -and $wmiBri -ge 0 -and -not ($mons | Where-Object { $_.laptop })) {
      $m.laptop = $true; $m.bri = $wmiBri; $m.name = 'laptop'
    } elseif ($ei -lt $external.Count) {
      $e = $external[$ei]; $ei++
      $m.name = if ($e.name) { $e.name } else { $e.mfr }
    }
    if (-not $m.name) { $m.name = 'screen ' + ($mons.IndexOf($m) + 1) }
  }
  return ConvertTo-Json -InputObject @($mons) -Compress -Depth 4
}

# ------------------------------------------------------------------ display extras (thumbnails, screenshots, night light, keep awake, lock, dark mode)
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class PdSys {
  [DllImport("user32.dll")] public static extern bool LockWorkStation();
  [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, UIntPtr w, string l, uint f, uint t, out UIntPtr r);
}
'@
$script:awake = $false
function Get-Jpeg($bmp, [int]$maxW, [int]$q) {
  $tw = [Math]::Min($maxW, $bmp.Width); $th = [int]($bmp.Height * $tw / $bmp.Width)
  $sm = New-Object System.Drawing.Bitmap $tw, $th
  $g = [System.Drawing.Graphics]::FromImage($sm); $g.InterpolationMode = 'HighQualityBilinear'; $g.DrawImage($bmp, 0, 0, $tw, $th); $g.Dispose()
  $enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
  $ps = New-Object System.Drawing.Imaging.EncoderParameters 1
  $ps.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]$q)
  $ms = New-Object System.IO.MemoryStream; $sm.Save($ms, $enc, $ps); $sm.Dispose()
  return 'data:image/jpeg;base64,' + [Convert]::ToBase64String($ms.ToArray())
}
function Get-Grab([int]$x, [int]$y, [int]$w, [int]$h) {
  $bmp = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($x, $y, 0, 0, $bmp.Size); $g.Dispose()
  return $bmp
}
function Get-Thumb([int]$x, [int]$y, [int]$w, [int]$h) {
  $bmp = Get-Grab $x $y $w $h
  try { return ConvertTo-Json (Get-Jpeg $bmp 720 50) -Compress } finally { $bmp.Dispose() }
}
# Live view on the phone: a bigger, lighter frame than a screenshot (nothing is saved).
function Get-Live([int]$x, [int]$y, [int]$w, [int]$h) {
  $bmp = Get-Grab $x $y $w $h
  try { return ConvertTo-Json (Get-Jpeg $bmp 1280 55) -Compress } finally { $bmp.Dispose() }
}
function Save-Shot([int]$x, [int]$y, [int]$w, [int]$h) {
  $dir = Join-Path ([Environment]::GetFolderPath('MyPictures')) 'Phone Deck'
  New-Item -ItemType Directory -Force $dir | Out-Null
  $path = Join-Path $dir ('screen-' + (Get-Date -Format 'yyyy-MM-dd_HH-mm-ss') + '.png')
  $bmp = Get-Grab $x $y $w $h
  try { $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png); return ConvertTo-Json @{ path = $path; img = (Get-Jpeg $bmp 1600 80) } -Compress } finally { $bmp.Dispose() }
}
$script:nlKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\CloudStore\Store\DefaultAccount\Current\default$windows.data.bluelightreduction.bluelightreductionstate\windows.data.bluelightreduction.bluelightreductionstate'
function Get-Night { try { return ([byte[]](Get-ItemProperty $script:nlKey -ErrorAction Stop).Data)[18] -eq 0x15 } catch { return $null } }
function Set-Night([bool]$on) {
  # Windows keeps night light in an undocumented blob: byte 18 is 0x15 when on, and "on" carries two extra bytes at 23.
  $d = [byte[]](Get-ItemProperty $script:nlKey -ErrorAction Stop).Data
  if ((Get-Night) -eq $on) { return }
  $bak = Join-Path $env:APPDATA 'PhoneDeck\nightlight-backup.bin'
  if (-not (Test-Path $bak)) { [IO.File]::WriteAllBytes($bak, $d) }
  $l = New-Object 'System.Collections.Generic.List[byte]'; $l.AddRange($d)
  if ($on) { $l[18] = 0x15; $l.InsertRange(23, [byte[]](0x10, 0x00)) } else { $l[18] = 0x13; $l.RemoveRange(23, 2) }
  for ($i = 10; $i -lt 15; $i++) { if ($l[$i] -ne 0xff) { $l[$i]++; break } } # newer timestamp, so Windows applies it
  Set-ItemProperty $script:nlKey -Name Data -Value ([byte[]]$l.ToArray())
}
$script:themeKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
function Get-Dark { try { return (Get-ItemProperty $script:themeKey -ErrorAction Stop).AppsUseLightTheme -eq 0 } catch { return $false } }
function Set-Dark([bool]$on) {
  $v = if ($on) { 0 } else { 1 }
  Set-ItemProperty $script:themeKey -Name AppsUseLightTheme -Value $v -Type DWord
  Set-ItemProperty $script:themeKey -Name SystemUsesLightTheme -Value $v -Type DWord
  $r = [UIntPtr]::Zero; [PdSys]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'ImmersiveColorSet', 2, 1000, [ref]$r) | Out-Null
}
function Set-Awake([bool]$on) {
  # held by this helper's thread for as long as the agent runs
  if ($on) { [PdSys]::SetThreadExecutionState([uint32]'0x80000003') | Out-Null } else { [PdSys]::SetThreadExecutionState([uint32]'0x80000000') | Out-Null }
  $script:awake = $on
}
# More display controls: projection mode, laptop HDR, laptop resolution/refresh, screens off, grayscale, do not disturb.
# None of these talk to an external screen itself (no DDC): they are Windows settings, and HDR/resolution only touch the laptop panel.
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Collections.Generic; using System.Text;
public static class PdDisp {
  [StructLayout(LayoutKind.Sequential)] struct LUID { public uint Lo; public int Hi; }
  [StructLayout(LayoutKind.Sequential)] struct PSRC { public LUID a; public uint id, mode, flags; }
  [StructLayout(LayoutKind.Sequential)] struct RAT { public uint n, d; }
  [StructLayout(LayoutKind.Sequential)] struct PTGT { public LUID a; public uint id, mode, tech, rot, scal; public RAT hz; public uint scan; public int avail; public uint flags; }
  [StructLayout(LayoutKind.Sequential)] struct PATH { public PSRC s; public PTGT t; public uint flags; }
  [StructLayout(LayoutKind.Sequential, Size = 64)] struct MODE { public uint type; }
  [StructLayout(LayoutKind.Sequential)] struct HDRGET { public uint type, size; public LUID a; public uint id, value, enc, bits; }
  [StructLayout(LayoutKind.Sequential)] struct HDRSET { public uint type, size; public LUID a; public uint id, value; }
  [DllImport("user32.dll")] static extern int GetDisplayConfigBufferSizes(uint f, out uint np, out uint nm);
  [DllImport("user32.dll")] static extern int QueryDisplayConfig(uint f, ref uint np, [Out] PATH[] p, ref uint nm, [Out] MODE[] m, out uint topo);
  [DllImport("user32.dll")] static extern int QueryDisplayConfig(uint f, ref uint np, [Out] PATH[] p, ref uint nm, [Out] MODE[] m, IntPtr topo);
  [DllImport("user32.dll")] static extern int DisplayConfigGetDeviceInfo(ref HDRGET h);
  [DllImport("user32.dll")] static extern int DisplayConfigSetDeviceInfo(ref HDRSET h);
  /** 1 laptop only, 2 duplicate, 4 extend, 8 other screen only */
  public static uint Topology() { uint np, nm, t; GetDisplayConfigBufferSizes(4, out np, out nm); QueryDisplayConfig(4, ref np, new PATH[np], ref nm, new MODE[nm], out t); return t; }
  static PATH[] Paths() { uint np, nm; GetDisplayConfigBufferSizes(2, out np, out nm); var p = new PATH[np]; QueryDisplayConfig(2, ref np, p, ref nm, new MODE[nm], IntPtr.Zero); Array.Resize(ref p, (int)np); return p; }
  /** laptop HDR: -1 not available, 0 off, 1 on */
  public static int Hdr() {
    foreach (var p in Paths()) if (p.t.tech == 0x80000000) {
      var h = new HDRGET(); h.type = 9; h.size = (uint)Marshal.SizeOf(typeof(HDRGET)); h.a = p.t.a; h.id = p.t.id;
      if (DisplayConfigGetDeviceInfo(ref h) != 0 || (h.value & 1) == 0 || (h.value & 8) != 0) return -1;
      return (h.value & 2) != 0 ? 1 : 0;
    }
    return -1;
  }
  public static void SetHdr(bool on) {
    foreach (var p in Paths()) if (p.t.tech == 0x80000000) { var h = new HDRSET(); h.type = 10; h.size = (uint)Marshal.SizeOf(typeof(HDRSET)); h.a = p.t.a; h.id = p.t.id; h.value = on ? 1u : 0u; DisplayConfigSetDeviceInfo(ref h); return; }
    throw new Exception("Laptop screen not found");
  }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName; public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra; public int dmFields;
    public int dmPositionX, dmPositionY, dmDisplayOrientation, dmDisplayFixedOutput; public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName; public short dmLogPixels; public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency;
    public int dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettings(string dev, int i, ref DEVMODE dm);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettingsEx(string dev, ref DEVMODE dm, IntPtr h, uint flags, IntPtr p);
  static DEVMODE New() { var d = new DEVMODE(); d.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE)); return d; }
  /** {"cur":"1920x1080@144","modes":["1920x1080@144",...]} */
  public static string Modes(string dev) {
    var d = New(); var set = new List<string>();
    for (int i = 0; EnumDisplaySettings(dev, i, ref d); i++) { string k = d.dmPelsWidth + "x" + d.dmPelsHeight + "@" + d.dmDisplayFrequency; if (d.dmBitsPerPel == 32 && d.dmPelsWidth >= 1280 && !set.Contains(k)) set.Add(k); }
    EnumDisplaySettings(dev, -1, ref d);
    var b = new StringBuilder("{\"cur\":\"" + d.dmPelsWidth + "x" + d.dmPelsHeight + "@" + d.dmDisplayFrequency + "\",\"modes\":[");
    for (int i = 0; i < set.Count; i++) b.Append(i > 0 ? "," : "").Append('"').Append(set[i]).Append('"');
    return b.Append("]}").ToString();
  }
  public static void SetMode(string dev, int w, int h, int hz) {
    var d = New(); EnumDisplaySettings(dev, -1, ref d);
    d.dmPelsWidth = w; d.dmPelsHeight = h; d.dmDisplayFrequency = hz; d.dmFields = 0x80000 | 0x100000 | 0x400000;
    int r = ChangeDisplaySettingsEx(dev, ref d, IntPtr.Zero, 1, IntPtr.Zero);
    if (r != 0) throw new Exception("Windows refused that mode (" + r + ")");
  }

  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, int dx, int dy, uint d, IntPtr e);
  public static void ScreensOff() { PostMessage((IntPtr)0xffff, 0x112, (IntPtr)0xF170, (IntPtr)2); }
  public static void Wake() { mouse_event(1, 1, 0, 0, IntPtr.Zero); mouse_event(1, -1, 0, 0, IntPtr.Zero); }

  [DllImport("Magnification.dll")] static extern bool MagInitialize();
  [DllImport("Magnification.dll")] static extern bool MagSetFullscreenColorEffect(float[] m);
  static bool magOk; public static bool Gray;
  /** Whole-screen grayscale. Held by this helper: it ends by itself if the agent stops. */
  public static void SetGray(bool on) {
    if (!magOk) magOk = MagInitialize();
    float[] m = on ? new float[] { .3f,.3f,.3f,0,0, .59f,.59f,.59f,0,0, .11f,.11f,.11f,0,0, 0,0,0,1,0, 0,0,0,0,1 } : new float[] { 1,0,0,0,0, 0,1,0,0,0, 0,0,1,0,0, 0,0,0,1,0, 0,0,0,0,1 };
    if (!MagSetFullscreenColorEffect(m)) throw new Exception("Grayscale is not available");
    Gray = on;
  }

  // Do Not Disturb: the quiet-hours state the taskbar's own button uses (0 off, 1 on).
  [DllImport("ntdll.dll")] static extern int NtQueryWnfStateData(ref ulong n, IntPtr t, IntPtr s, out uint stamp, byte[] b, ref uint size);
  [DllImport("ntdll.dll")] static extern int NtUpdateWnfStateData(ref ulong n, byte[] b, uint size, IntPtr t, IntPtr s, uint stamp, uint check);
  const ulong QH = 0x0D83063EA3BF1C75;
  public static bool Dnd() { ulong n = QH; uint st; byte[] b = new byte[4]; uint sz = 4; return NtQueryWnfStateData(ref n, IntPtr.Zero, IntPtr.Zero, out st, b, ref sz) == 0 && BitConverter.ToInt32(b, 0) != 0; }
  public static void SetDnd(bool on) { ulong n = QH; byte[] b = BitConverter.GetBytes(on ? 1 : 0); NtUpdateWnfStateData(ref n, b, 4, IntPtr.Zero, IntPtr.Zero, 0, 0); }

  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool SystemParametersInfo(uint a, uint b, string c, uint d);
}
'@
# Next picture in the current wallpaper's folder (name order, wraps around).
function Set-NextWallpaper {
  $cur = (Get-ItemProperty 'HKCU:\Control Panel\Desktop').WallPaper
  if (-not $cur -or -not (Test-Path -LiteralPath $cur)) { throw 'No picture wallpaper is set' }
  $all = @(Get-ChildItem -LiteralPath (Split-Path $cur) -File | Where-Object { $_.Extension -match '^\.(jpe?g|png|bmp)$' } | Sort-Object Name)
  if ($all.Count -lt 2) { throw 'Only one picture in the wallpaper folder' }
  $i = [array]::FindIndex($all, [Predicate[object]]{ param($f) $f.FullName -eq $cur })
  $next = $all[($i + 1) % $all.Count]
  [PdDisp]::SystemParametersInfo(20, 0, $next.FullName, 3) | Out-Null
  ConvertTo-Json @{ name = $next.BaseName; n = ($i + 2); of = $all.Count } -Compress
}
function Get-DispState {
  $hdr = [PdDisp]::Hdr()
  ConvertTo-Json @{ night = (Get-Night); awake = $script:awake; dark = (Get-Dark); gray = [PdDisp]::Gray; dnd = [PdDisp]::Dnd(); hdr = $(if ($hdr -lt 0) { $null } else { $hdr -eq 1 }); topo = [PdDisp]::Topology() } -Compress
}

# ------------------------------------------------------------------ app launcher: Start menu apps with their icons
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Drawing; using System.Drawing.Imaging; using System.Runtime.InteropServices;
public static class PdIcon {
  [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItemImageFactory { [PreserveSig] int GetImage(SZ size, int flags, out IntPtr phbm); }
  [StructLayout(LayoutKind.Sequential)] struct SZ { public int cx, cy; }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory ppv);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);
  // PNG bytes of the icon Windows shows for a shell item (works for desktop and Store apps), or null.
  public static byte[] Png(string parsing, int size) { return Png(parsing, size, 0x4); }
  // flags 0x4 = icon only; 0x0 = a picture preview (thumbnail) when the file has one, else its icon
  public static byte[] Png(string parsing, int size, int flags) {
    IShellItemImageFactory f;
    try { SHCreateItemFromParsingName(parsing, IntPtr.Zero, typeof(IShellItemImageFactory).GUID, out f); } catch { return null; }
    IntPtr hb;
    if (f.GetImage(new SZ { cx = size, cy = size }, flags, out hb) != 0) return null;
    try {
      using (Bitmap b = Image.FromHbitmap(hb)) {
        BitmapData d = b.LockBits(new Rectangle(0, 0, b.Width, b.Height), ImageLockMode.ReadOnly, b.PixelFormat);
        try {
          using (Bitmap a = new Bitmap(d.Width, d.Height, d.Stride, PixelFormat.Format32bppArgb, d.Scan0)) // keeps the transparency FromHbitmap drops
          using (var ms = new System.IO.MemoryStream()) { a.Save(ms, ImageFormat.Png); return ms.ToArray(); }
        } finally { b.UnlockBits(d); }
      }
    } finally { DeleteObject(hb); }
  }
}
'@
function Get-Apps {
  $dir = Join-Path $env:APPDATA 'PhoneDeck\iconcache'
  New-Item -ItemType Directory -Force $dir | Out-Null
  $md5 = [System.Security.Cryptography.MD5]::Create()
  $out = foreach ($a in (Get-StartApps | Sort-Object Name)) {
    $key = -join ($md5.ComputeHash([Text.Encoding]::UTF8.GetBytes($a.AppID)) | ForEach-Object { $_.ToString('x2') })
    $file = Join-Path $dir "$key.png"
    if (-not (Test-Path $file)) {
      $png = [PdIcon]::Png('shell:AppsFolder\' + $a.AppID, 48)
      if ($png) { [IO.File]::WriteAllBytes($file, $png) } else { [IO.File]::WriteAllBytes($file, [byte[]]@()) } # empty = no icon, don't try again
    }
    $bytes = [IO.File]::ReadAllBytes($file)
    @{ name = $a.Name; id = $a.AppID; icon = $(if ($bytes.Length) { 'data:image/png;base64,' + [Convert]::ToBase64String($bytes) } else { '' }) }
  }
  ConvertTo-Json -InputObject @($out) -Compress
}
# Start's pinned list, in order (Export-StartLayout lists every pin, folder members included, but no folder names).
function Get-StartPins {
  $f = Join-Path $env:TEMP 'phonedeck-startpins.json'
  Export-StartLayout -Path $f
  $j = Get-Content $f -Raw -Encoding UTF8 | ConvertFrom-Json
  Remove-Item $f -ErrorAction SilentlyContinue
  $out = foreach ($p in $j.pinnedList) {
    if ($p.packagedAppId) { @{ pkg = $p.packagedAppId } }
    elseif ($p.desktopAppLink) { @{ lnk = [IO.Path]::GetFileNameWithoutExtension([Environment]::ExpandEnvironmentVariables($p.desktopAppLink)) } }
  }
  ConvertTo-Json -InputObject @($out) -Compress
}
function Start-App([string]$b64) {
  $id = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))
  # Start entries that are links (googleplaygames://, steam://) open as links; the rest by their Start id
  if ($id -match '^[a-z][a-z0-9+.-]*://') { Start-Process $id } else { Start-Process explorer.exe ('shell:AppsFolder\' + $id) }
  '"ok"'
}

Write-Output 'ready'
# Windows' own (unofficial) desktop interface: loaded only when first needed
function Use-Quick { if (-not (Get-Command Get-QState -EA SilentlyContinue)) { . (Join-Path $PSScriptRoot 'quick.ps1') } }
function Use-Vd { if (-not ('PdVd.Vd' -as [type])) { Add-Type -Path (Join-Path $PSScriptRoot 'vdesk.cs') } }

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  $parts = $line.Trim() -split ' '
  if ($parts.Count -lt 2) { continue }
  $id = $parts[0]; $cmd = $parts[1]
  $a = @(); if ($parts.Count -gt 2) { $a = $parts[2..($parts.Count - 1)] }
  try {
    $res = switch ($cmd) {
      'ping'     { '"pong"' }
      'stats'    { [PdHub]::Stats() }
      'vol'      { [PdHub]::Vol() }
      'volset'   { [PdHub]::VolSet([int]$a[0]) }
      'mute'     { [PdHub]::Mute($a[0] -eq '1') }
      'sessions' { [PdHub]::Sessions() }
      'appvol'   { [PdHub]::AppVol(($a[1..($a.Count - 1)] -join ' '), [int]$a[0], -1) }
      'appmute'  { [PdHub]::AppVol(($a[1..($a.Count - 1)] -join ' '), -1, [int]$a[0]) }
      'monitors' { Get-Monitors }
      'bri'      {
        if ($a[1] -eq 'laptop') { Set-WmiBrightness ([int]$a[0]); '{"dev":"laptop","value":' + [int]$a[0] + '}' }
        else { [PdHub]::SetVcp($a[1], 0x10, [int]$a[0]) }
      }
      'con'      { [PdHub]::SetVcp($a[1], 0x12, [int]$a[0]) }
      'windows'  { [PdHub]::WindowsJson() }
      'focus'    { [PdHub]::Focus([long]$a[0]); '"ok"' }
      'tomon'    { [PdHub]::ToMon([long]$a[0], $a[1]); '"ok"' }
      'place'    { $dev = $a[1]; if ($dev -eq '-') { $dev = $null }; [PdHub]::Place([long]$a[0], $dev, [int]$a[2], [int]$a[3], [int]$a[4], [int]$a[5]); '"ok"' }
      'max'      { [PdHub]::Max([long]$a[0]); '"ok"' }
      'maximize' { [PdHub]::Maximize([long]$a[0]); '"ok"' }
      'min'      { [PdHub]::Min([long]$a[0]); '"ok"' }
      'close'    { [PdHub]::Close([long]$a[0]); '"ok"' }
      'setrect'  { [PdHub]::SetRect([long]$a[0], [int]$a[1], [int]$a[2], [int]$a[3], [int]$a[4]); '"ok"' }
      'vdname'   { Use-Vd; [PdVd.Vd]::Rename($a[0], ($a[1..($a.Count - 1)] -join ' ')); '"ok"' }
      'vdwins'   { Use-Vd; [PdVd.Vd]::WinsOn($a[0]) }
      'vdmove'   { Use-Vd; [PdVd.Vd]::Move([IntPtr][long]$a[0], $a[1]); '"ok"' }
      # browsers that have a real window (Edge can run in the background with none)
      'brwins'   { ConvertTo-Json -Compress -InputObject @(Get-Process chrome, msedge, brave, vivaldi -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { $_.ProcessName.ToLower() } | Select-Object -Unique) }
      # the folder shown in the File Explorer window in front ("" when it isn't a normal folder)
      'expath'   { $fg = [PdHub]::Fg(); $w = @((New-Object -ComObject Shell.Application).Windows()) | Where-Object { try { $_.HWND -eq $fg } catch { $false } } | Select-Object -First 1
                   $p = ''; try { $p = [string]$w.Document.Folder.Self.Path } catch { }; if ($p -notmatch '^[A-Za-z]:\\|^\\\\') { $p = '' }; ConvertTo-Json -Compress $p }
      'titles'   { [PdHub]::AllTitles() }
      # the .exe path of the app in front (games live under steamapps, Epic Games, XboxGames...)
      'pads'     { [PdHub]::Pads() }
      'procpaths' { ConvertTo-Json -Compress @(Get-Process | Where-Object { $_.Path -and $_.Path -notmatch '^C:\\Windows\\' } | ForEach-Object { @{ pid = $_.Id; path = $_.Path } }) }
      'fgpath'   { $p = ''; try { $p = (Get-Process -Id ([PdHub]::FgPid())).Path } catch { }; ConvertTo-Json -Compress @{ path = [string]$p; full = [PdHub]::FgFull() } }
      # long jobs running on the pc: package installs and docker builds (by their command line)
      'jobs'     { $l = @(Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='docker.exe' OR Name='docker-compose.exe' OR Name='pnpm.exe' OR Name='yarn.exe' OR Name='bun.exe'" | Where-Object { $_.CommandLine -match '(npm-cli\.js"?|pnpm|yarn|bun)\s+(install|ci|i|add)(\s|$)|\sbuild(\s|$)|compose.*\s(build|up\s.*--build)' } | ForEach-Object { @{ pid = $_.ProcessId; cmd = ([string]$_.CommandLine).Substring(0, [Math]::Min(300, ([string]$_.CommandLine).Length)); start = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } }); ConvertTo-Json -Compress -InputObject $l }
      'minall'   { (New-Object -ComObject Shell.Application).MinimizeAll(); '"ok"' }
      'swap'     { [PdHub]::Swap($a[0], $a[1]); '"ok"' }
      'live'     { Get-Live ([int]$a[0]) ([int]$a[1]) ([int]$a[2]) ([int]$a[3]) }
      'thumb'    { Get-Thumb ([int]$a[0]) ([int]$a[1]) ([int]$a[2]) ([int]$a[3]) }
      'shot'     { Save-Shot ([int]$a[0]) ([int]$a[1]) ([int]$a[2]) ([int]$a[3]) }
      'dstate'   { Get-DispState }
      'night'    { Set-Night ($a[0] -eq '1'); Get-DispState }
      'dark'     { Set-Dark ($a[0] -eq '1'); Get-DispState }
      'awake'    { Set-Awake ($a[0] -eq '1'); Get-DispState }
      'lock'     { [PdSys]::LockWorkStation() | Out-Null; '"ok"' }
      'scale'    { Start-Process 'ms-settings:display'; '"ok"' }
      'gray'     { [PdDisp]::SetGray($a[0] -eq '1'); Get-DispState }
      'dnd'      { [PdDisp]::SetDnd($a[0] -eq '1'); Get-DispState }
      'hdr'      { [PdDisp]::SetHdr($a[0] -eq '1'); Start-Sleep -Milliseconds 800; Get-DispState }
      'project'  { Start-Process DisplaySwitch.exe -ArgumentList ('/' + $a[0]); '"ok"' }
      'modes'    { [PdDisp]::Modes($a[0]) }
      'setmode'  { [PdDisp]::SetMode($a[0], [int]$a[1], [int]$a[2], [int]$a[3]); [PdDisp]::Modes($a[0]) }
      'screensoff' { [PdDisp]::ScreensOff(); '"ok"' }
      'wake'     { [PdDisp]::Wake(); '"ok"' }
      'wallnext' { Set-NextWallpaper }
      'apps'     { Get-Apps }
      # file icons or picture previews for the files page: ficons <size> <0 icon | 1 preview> <base64 path>...
      'ficons'   {
        $sz = [int]$a[0]; $fl = $(if ($a[1] -eq '1') { 0 } else { 4 })
        $o = foreach ($b in $a[2..($a.Count - 1)]) {
          $p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b))
          $png = [PdIcon]::Png($p, $sz, $fl)
          $(if ($png) { 'data:image/png;base64,' + [Convert]::ToBase64String($png) } else { '' })
        }
        ConvertTo-Json -Compress -InputObject @($o)
      }
      'qstate'   { Use-Quick; Get-QState }
      'qbt'      { Use-Quick; Get-QBt }
      'qbton'    { Use-Quick; Set-QBtOn }
      'qhotspot' { Use-Quick; Set-QHotspot ($a[0] -eq '1') }
      'startpins' { Get-StartPins }
      'launch'   { Start-App $a[0] }
      default    { throw "Unknown command $cmd" }
    }
    [Console]::Out.WriteLine("$id ok $res")
  } catch {
    $msg = $_.Exception.Message -replace '[\r\n]+', ' '
    [Console]::Out.WriteLine("$id err $msg")
  }
  [Console]::Out.Flush()
}
