# Phone Deck input helper. Started once by the agent and kept running.
# Reads one command per line on stdin:
#   combo <vk>,<vk>,...   press keys down in order, release in reverse
#   text <base64-utf8>    type unicode text
#   fg                    replies "ok <process>|<window title>" of the focused window
#   ping                  replies "pong"
# Each command is answered with "ok" or "err <message>" on stdout.

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class PhoneDeckInput {
    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)]
    struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)]
    struct INPUT { public uint type; public InputUnion u; }

    [DllImport("user32.dll", SetLastError = true)]
    static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    const uint INPUT_KEYBOARD = 1;
    const uint KEYUP = 0x0002;
    const uint UNICODE = 0x0004;
    const uint EXTENDED = 0x0001;

    static bool IsExtended(ushort vk) {
        switch (vk) {
            case 0x21: case 0x22: case 0x23: case 0x24: // pgup pgdn end home
            case 0x25: case 0x26: case 0x27: case 0x28: // arrows
            case 0x2C: case 0x2D: case 0x2E:             // prtsc ins del
            case 0x5B: case 0x5C: case 0x5D:             // win keys, apps
            case 0x6F: case 0x90:                        // num divide, numlock
            case 0xA3: case 0xA5:                        // rctrl ralt
            case 0xAD: case 0xAE: case 0xAF:             // volume
            case 0xB0: case 0xB1: case 0xB2: case 0xB3:  // media
                return true;
        }
        return false;
    }

    static INPUT Key(ushort vk, ushort scan, uint flags) {
        INPUT i = new INPUT();
        i.type = INPUT_KEYBOARD;
        i.u.ki.wVk = vk;
        i.u.ki.wScan = scan;
        i.u.ki.dwFlags = flags;
        return i;
    }

    static void Send(INPUT[] inputs) {
        uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
        if (sent != inputs.Length) throw new Exception("SendInput blocked (is the focused window running as admin?)");
    }

    public static void Combo(ushort[] vks) {
        INPUT[] inputs = new INPUT[vks.Length * 2];
        for (int n = 0; n < vks.Length; n++) {
            uint ext = IsExtended(vks[n]) ? EXTENDED : 0;
            inputs[n] = Key(vks[n], 0, ext);
            inputs[vks.Length * 2 - 1 - n] = Key(vks[n], 0, ext | KEYUP);
        }
        Send(inputs);
    }

    [DllImport("user32.dll")]
    static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder sb, int max);

    // "ProcessName|Window title" of the focused window.
    public static string Foreground() {
        IntPtr h = GetForegroundWindow();
        if (h == IntPtr.Zero) return "|";
        uint pid;
        GetWindowThreadProcessId(h, out pid);
        string name = "";
        try { name = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName; } catch { }
        System.Text.StringBuilder sb = new System.Text.StringBuilder(512);
        GetWindowText(h, sb, 512);
        return name + "|" + sb.ToString().Replace("\r", " ").Replace("\n", " ");
    }

    // Mouse, for the phone touchpad: relative moves, buttons, wheel.
    const uint INPUT_MOUSE = 0;
    static INPUT Mouse(uint flags, int dx, int dy, uint data) {
        INPUT i = new INPUT(); i.type = INPUT_MOUSE;
        i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.mouseData = data; i.u.mi.dwFlags = flags;
        return i;
    }
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    public static void Aware() { try { SetProcessDPIAware(); } catch { } } // real pixels, same as the screen list
    public static void MoveTo(int x, int y) { SetCursorPos(x, y); }
    public static void Move(int dx, int dy) { Send(new INPUT[] { Mouse(0x0001, dx, dy, 0) }); }
    static uint Down(string b) { return b == "r" ? 0x0008u : b == "m" ? 0x0020u : 0x0002u; }
    public static void Button(string b, string how) {
        uint d = Down(b), u = d << 1;
        if (how == "down") Send(new INPUT[] { Mouse(d, 0, 0, 0) });
        else if (how == "up") Send(new INPUT[] { Mouse(u, 0, 0, 0) });
        else Send(new INPUT[] { Mouse(d, 0, 0, 0), Mouse(u, 0, 0, 0) });
    }
    public static void Wheel(int amount, bool horizontal) { Send(new INPUT[] { Mouse(horizontal ? 0x1000u : 0x0800u, 0, 0, unchecked((uint)amount)) }); }

    public static void Text(string text) {
        foreach (char c in text) {
            if (c == '\r') continue;
            if (c == '\n') { Combo(new ushort[] { 0x0D }); continue; }
            if (c == '\t') { Combo(new ushort[] { 0x09 }); continue; }
            Send(new INPUT[] { Key(0, c, UNICODE), Key(0, c, UNICODE | KEYUP) });
        }
    }
}
'@

[PhoneDeckInput]::Aware()
[Console]::Out.WriteLine('ready')
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    try {
        $space = $line.IndexOf(' ')
        if ($space -lt 0) { $cmd = $line; $arg = '' } else { $cmd = $line.Substring(0, $space); $arg = $line.Substring($space + 1) }
        switch ($cmd) {
            'combo' {
                [UInt16[]]$vks = @($arg.Split(",") | ForEach-Object { [UInt16]$_ })
                [PhoneDeckInput]::Combo($vks)
                [Console]::Out.WriteLine('ok')
            }
            'text' {
                $text = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($arg))
                [PhoneDeckInput]::Text($text)
                [Console]::Out.WriteLine('ok')
            }
            'fg' { [Console]::Out.WriteLine('ok ' + [PhoneDeckInput]::Foreground()) }
            'moveto' { $p = $arg.Split(' '); [PhoneDeckInput]::MoveTo([int]$p[0], [int]$p[1]); [Console]::Out.WriteLine('ok') }
            'move' { $p = $arg.Split(' '); [PhoneDeckInput]::Move([int]$p[0], [int]$p[1]); [Console]::Out.WriteLine('ok') }
            'button' { $p = $arg.Split(' '); [PhoneDeckInput]::Button($p[0], $p[1]); [Console]::Out.WriteLine('ok') }
            'wheel' { $p = $arg.Split(' '); [PhoneDeckInput]::Wheel([int]$p[0], $p[1] -eq 'h'); [Console]::Out.WriteLine('ok') }
            'ping' { [Console]::Out.WriteLine('pong') }
            default { [Console]::Out.WriteLine("err unknown command $cmd") }
        }
    } catch {
        $msg = $_.Exception.Message -replace "`r?`n", ' '
        [Console]::Out.WriteLine("err $msg")
    }
    [Console]::Out.Flush()
}
