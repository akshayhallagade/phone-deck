using System; using System.Collections.Generic; using System.Diagnostics; using System.Runtime.InteropServices; using System.Text;
namespace PdVd {
  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("6D5140C1-7436-11CE-8034-00AA006009FA")]
  interface IServiceProvider10 { [return: MarshalAs(UnmanagedType.IUnknown)] object QueryService(ref Guid service, ref Guid riid); }
  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("92CA9DCD-5622-4BBA-A805-5E9F541BD8C9")]
  interface IObjectArray { void GetCount(out int count); void GetAt(int index, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out object obj); }
  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("372E1D3B-38D3-42E4-A15B-8AB2B178F513")]
  interface IApplicationView { }
  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("1841C6D7-4F9D-42C0-AF41-8747538F10E5")]
  interface IApplicationViewCollection {
    int GetViews(out IObjectArray a); int GetViewsByZOrder(out IObjectArray a); int GetViewsByAppUserModelId(string id, out IObjectArray a);
    int GetViewForHwnd(IntPtr hwnd, out IApplicationView view);
  }
  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("3F07F4BE-B107-441A-AF0F-39D82529072C")]
  interface IVirtualDesktop { bool IsViewVisible(IApplicationView view); Guid GetId(); }
  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("53F5CA0B-158F-4124-900C-057158060B27")]
  interface IVirtualDesktopManagerInternal {
    int GetCount(); void MoveViewToDesktop(IApplicationView view, IVirtualDesktop desktop); bool CanViewMoveDesktops(IApplicationView view);
    IVirtualDesktop GetCurrentDesktop(); IObjectArray GetDesktops(); [PreserveSig] int GetAdjacentDesktop(IVirtualDesktop from, int direction, out IVirtualDesktop desktop);
    void SwitchDesktop(IVirtualDesktop desktop); void SwitchDesktopAndMoveForegroundView(IVirtualDesktop desktop); IVirtualDesktop CreateDesktop();
    void MoveDesktop(IVirtualDesktop desktop, int nIndex); void RemoveDesktop(IVirtualDesktop desktop, IVirtualDesktop fallback); IVirtualDesktop FindDesktop(ref Guid id);
    void GetDesktopSwitchIncludeExcludeViews(IVirtualDesktop desktop, out IObjectArray o1, out IObjectArray o2);
    void SetDesktopName(IVirtualDesktop desktop, [MarshalAs(UnmanagedType.HString)] string name);
  }
  // the official (documented) one: which desktop a window is on
  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("A5CD92FF-29BE-454C-8D04-D82879FB3F1B")]
  interface IVirtualDesktopManager { [PreserveSig] int IsWindowOnCurrentVirtualDesktop(IntPtr h, out int on); [PreserveSig] int GetWindowDesktopId(IntPtr h, out Guid id); }
  public static class Vd {
    delegate bool EnumProc(IntPtr h, IntPtr p);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr p);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, int c);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    static string J(string s) { var b = new StringBuilder("\""); foreach (char ch in s) { if (ch == '"' || ch == '\\') b.Append('\\').Append(ch); else if (ch < ' ') b.Append(' '); else b.Append(ch); } return b.Append('"').ToString(); }
    /** The windows that live on one desktop: [{"app":..,"title":..}] */
    public static string WinsOn(string id) {
      Guid want = new Guid(id);
      var vm = (IVirtualDesktopManager)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("AA509086-5CA9-4C25-8F95-589D3C07B48A")));
      var outp = new List<string>();
      EnumWindows(delegate (IntPtr h, IntPtr p) {
        if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero || (GetWindowLong(h, -20) & 0x80) != 0) return true;
        var t = new StringBuilder(256); GetWindowText(h, t, 256); if (t.Length == 0) return true;
        Guid g; if (vm.GetWindowDesktopId(h, out g) != 0 || g != want) return true;
        uint pid; GetWindowThreadProcessId(h, out pid); string app = "?";
        try { app = Process.GetProcessById((int)pid).ProcessName; } catch { }
        if (app == "TextInputHost" || app == "ShellExperienceHost" || app == "SearchHost" || app == "StartMenuExperienceHost" || app == "explorer" && t.ToString() == "Program Manager") return true;
        outp.Add("{\"app\":" + J(app) + ",\"title\":" + J(t.ToString()) + "}");
        return true;
      }, IntPtr.Zero);
      return "[" + string.Join(",", outp) + "]";
    }
    static IVirtualDesktopManagerInternal M; static IApplicationViewCollection C;
    static void Init() {
      if (M != null) return;
      var shell = (IServiceProvider10)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("C2F03A33-21F5-47FA-B4BB-156362A2F239")));
      Guid s = new Guid("C5E0CDCA-7B6E-41B2-9FC4-D93975CC467B"); Guid i = typeof(IVirtualDesktopManagerInternal).GUID;
      M = (IVirtualDesktopManagerInternal)shell.QueryService(ref s, ref i);
      Guid c = typeof(IApplicationViewCollection).GUID; C = (IApplicationViewCollection)shell.QueryService(ref c, ref c);
    }
    public static string Info() { Init(); return M.GetCount() + " " + M.GetCurrentDesktop().GetId().ToString("B").ToUpper(); }
    public static void Rename(string id, string name) { Init(); Guid g = new Guid(id); M.SetDesktopName(M.FindDesktop(ref g), name); }
    public static void Move(IntPtr hwnd, string id) {
      Init(); Guid g = new Guid(id); IApplicationView v; int hr = C.GetViewForHwnd(hwnd, out v);
      if (hr != 0 || v == null) throw new Exception("That window can't be moved");
      M.MoveViewToDesktop(v, M.FindDesktop(ref g));
    }
  }
}
