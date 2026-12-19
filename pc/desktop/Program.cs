// Phone Deck for Windows: the PC settings (and pairing) in a window of their own.
// The screens themselves are the pages Phone Deck already serves to this PC (http://localhost:8765/settings);
// this program is the window around them: own icon, taskbar button, dark title bar, one window at a time.
//   "Phone Deck.exe"         opens settings
//   "Phone Deck.exe" pair    opens "Pair a phone"
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.WinForms;

static class Program
{
    static readonly string Data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "PhoneDeck");
    /// The port Phone Deck answers on: "port" in settings.json when it is set there, else 8765 (same as the agent).
    static readonly int Port = ReadPort();
    static int ReadPort()
    {
        try
        {
            var m = System.Text.RegularExpressions.Regex.Match(File.ReadAllText(Path.Combine(Data, "settings.json")), "\"port\"\\s*:\\s*(\\d+)");
            if (m.Success && int.TryParse(m.Groups[1].Value, out int p) && p > 0 && p < 65536) return p;
        }
        catch { }
        return 8765;
    }

    [STAThread]
    static void Main(string[] args)
    {
        // at sign-in (Startup folder shortcut): start Phone Deck in the background, no window
        if (Array.IndexOf(args, "--startup") >= 0) { StartAgent(); return; }
        string page = args.Length > 0 && args[0].Trim('/').ToLowerInvariant() == "pair" ? "pair" : "settings";
        // one window at a time: a second start tells the first one which page to show, then leaves
        using var mine = new Mutex(true, "PhoneDeck.Desktop", out bool first);
        if (!first) { File.WriteAllText(Path.Combine(Data, "desktop-open.txt"), page); return; }

        Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
        SetProcessDPIAware();
        Application.Run(new DeckWindow(page));
    }

    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    /// Starts Phone Deck (pc\backend\run.js) hidden. Installed: {app}\node\node.exe + {app}\app\pc. Project folder: node from PATH, pc\ is two folders up.
    /// If it's already running, the new copy notices and closes itself.
    static void StartAgent()
    {
        var dir = AppDomain.CurrentDomain.BaseDirectory;
        var bundled = Path.Combine(dir, "node", "node.exe");
        var installed = File.Exists(bundled);
        var root = installed ? Path.Combine(dir, "app", "pc") : Path.GetFullPath(Path.Combine(dir, "..", ".."));
        try
        {
            Process.Start(new ProcessStartInfo(installed ? bundled : "node.exe", "\"" + Path.Combine(root, "backend", "run.js") + "\" --no-open")
            { WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true });
        }
        catch { }
    }

    class DeckWindow : Form
    {
        readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(11, 15, 23) };
        readonly System.Windows.Forms.Timer ask;
        string page;
        bool startedAgent;

        public DeckWindow(string page)
        {
            this.page = page;
            Text = "Phone Deck";
            Icon = new Icon(typeof(Program).Assembly.GetManifestResourceStream("PhoneDeck.app.ico"));
            BackColor = Color.FromArgb(11, 15, 23);
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(1040, 820);
            MinimumSize = new Size(560, 520);
            Controls.Add(web);

            Directory.CreateDirectory(Data);
            // a second start writes the page it wants into desktop-open.txt: check for that twice a second
            var askFile = Path.Combine(Data, "desktop-open.txt");
            var seen = File.Exists(askFile) ? File.GetLastWriteTimeUtc(askFile) : DateTime.MinValue;
            ask = new System.Windows.Forms.Timer { Interval = 500 };
            ask.Tick += (_, _) =>
            {
                if (!File.Exists(askFile) || File.GetLastWriteTimeUtc(askFile) == seen) return;
                seen = File.GetLastWriteTimeUtc(askFile);
                try { this.page = File.ReadAllText(askFile).Trim(); } catch { return; }
                Go();
                if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
                Activate();
            };
            ask.Start();
            Load += async (_, _) =>
            {
                try
                {
                    var env = await Microsoft.Web.WebView2.Core.CoreWebView2Environment.CreateAsync(null, Path.Combine(Data, "desktop-webview"));
                    await web.EnsureCoreWebView2Async(env);
                }
                catch (Exception ex)
                {
                    MessageBox.Show("Phone Deck couldn't open its window:\n" + ex.Message + "\n\nInstalling the Microsoft Edge WebView2 Runtime fixes this.", "Phone Deck", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    Close(); return;
                }
                var s = web.CoreWebView2.Settings;
                s.AreDevToolsEnabled = false; s.IsStatusBarEnabled = false; s.AreBrowserAcceleratorKeysEnabled = false; s.IsZoomControlEnabled = false;
                web.CoreWebView2.DocumentTitleChanged += (_, _) => Text = web.CoreWebView2.DocumentTitle;
                // links to anywhere else (Tailscale, Spotify ...) open in the normal browser
                web.CoreWebView2.NewWindowRequested += (_, e) => { e.Handled = true; Open(e.Uri); };
                web.CoreWebView2.NavigationStarting += (_, e) => { if (!IsOurs(e.Uri)) { e.Cancel = true; Open(e.Uri); } };
                web.CoreWebView2.NavigationCompleted += async (_, e) =>
                {
                    if (e.IsSuccess) return;
                    // Phone Deck isn't running: start it once, then keep trying
                    web.NavigateToString(Waiting);
                    if (!startedAgent) { startedAgent = true; StartAgent(); }
                    await Task.Delay(2500);
                    Go();
                };
                Go();
            };
        }

        void Go() => web.CoreWebView2?.Navigate($"http://localhost:{Port}/{page}");
        static bool IsOurs(string u) => u.StartsWith($"http://localhost:{Port}/") || u.StartsWith($"http://127.0.0.1:{Port}/") || u.StartsWith("data:") || u == "about:blank";
        static void Open(string u) { try { Process.Start(new ProcessStartInfo(u) { UseShellExecute = true }); } catch { } }


        // dark title bar, to match the page
        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            int on = 1; DwmSetWindowAttribute(Handle, 20, ref on, 4);
            int caption = 0x00170F0B; DwmSetWindowAttribute(Handle, 35, ref caption, 4); // title bar colour (Windows 11)
        }
        [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

        // the launch animation from the icon pack (launch.svg, built into the exe)
        static readonly string Waiting = WaitingHtml.Replace("{LAUNCH}", new StreamReader(typeof(Program).Assembly.GetManifestResourceStream("PhoneDeck.launch.svg")).ReadToEnd().Replace("width=\"320\" height=\"320\"", "width=\"160\" height=\"160\""));
        const string WaitingHtml = """
<!doctype html><meta charset=utf-8><body style="margin:0;height:100vh;display:grid;place-items:center;background:#0b0f17;color:#9CA3AF;font:15px 'Segoe UI',sans-serif">
<div style="text-align:center"><div style="width:160px;height:160px;margin:-20px auto 0">{LAUNCH}</div>
Starting Phone Deck…</div><style>@keyframes s{to{transform:rotate(360deg)}}</style>
""";
    }
}
