; Phone Deck installer (Inno Setup 6). Build it with pc\installer\build.ps1, which first gathers the files into pc\installer\stage.
#define AppVer GetEnv("PD_VERSION")
#if AppVer == ""
  #define AppVer "0.0.0"
#endif

[Setup]
AppId={{6E0C3D52-2A51-4F7C-9B1E-5D0A3C9E7A11}
AppName=Phone Deck
AppVersion={#AppVer}
AppVerName=Phone Deck {#AppVer}
AppPublisher=Phone Deck
VersionInfoVersion={#AppVer}
DefaultDirName={autopf}\Phone Deck
DefaultGroupName=Phone Deck
DisableProgramGroupPage=yes
DisableWelcomePage=no
DisableDirPage=no
UsePreviousTasks=no
; installs for you only, no admin needed (an admin can still choose "all users")
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir=..\..\dist
OutputBaseFilename=PhoneDeck-Setup-{#AppVer}
SetupIconFile=..\desktop\app.ico
UninstallDisplayIcon={app}\Phone Deck.exe
UninstallDisplayName=Phone Deck
WizardStyle=modern dark
WizardImageFile=wizard.bmp
WizardSmallImageFile=wizard-small.png
Compression=lzma2/ultra64
SolidCompression=yes
CloseApplications=yes
RestartApplications=no

[Messages]
WelcomeLabel2=This installs [name/ver] on your PC.%n%nPhone Deck turns your Android phone into a control pad for this PC: media, files, windows, focus, power and more. It works at home over Wi-Fi and anywhere with Tailscale.%n%nYour paired phones and settings are kept if you are updating.

[Tasks]
Name: startup; Description: "Start Phone Deck when I sign in (recommended)"
Name: firewall; Description: "Let phones on my home Wi-Fi reach Phone Deck (Windows asks for permission once)"
Name: desktopicon; Description: "Create a desktop shortcut"

[InstallDelete]
; the layout before pc\ and mobile\ (an update from an older version)
Type: filesandordirs; Name: "{app}\app\src"
Type: filesandordirs; Name: "{app}\app\public"
Type: filesandordirs; Name: "{app}\app\defaults"
Type: filesandordirs; Name: "{app}\app\node_modules"
Type: files; Name: "{app}\app\package.json"

[Files]
Source: "stage\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Phone Deck"; Filename: "{app}\Phone Deck.exe"; Comment: "Phone Deck settings"
Name: "{autodesktop}\Phone Deck"; Filename: "{app}\Phone Deck.exe"; Tasks: desktopicon
; start at sign-in: the app starts Phone Deck in the background (shows as "Phone Deck" in Task Manager > Startup apps)
Name: "{userstartup}\Phone Deck"; Filename: "{app}\Phone Deck.exe"; Parameters: "--startup"; Comment: "Starts Phone Deck in the background"; Tasks: startup

[Run]
; allow Phone Deck's own node.exe on home (private) networks. A normal install (just for you, no admin) asks for
; admin only for this; without it the phone often can't find the PC. Old rule first, so an update doesn't add a second one.
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Phone Deck"""; Flags: runhidden; Tasks: firewall; Check: IsAdminInstallMode
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Phone Deck"" dir=in action=allow program=""{app}\node\node.exe"" profile=private"; Flags: runhidden; Tasks: firewall; Check: IsAdminInstallMode
Filename: "{sys}\cmd.exe"; Parameters: "/c netsh advfirewall firewall delete rule name=""Phone Deck"" & netsh advfirewall firewall add rule name=""Phone Deck"" dir=in action=allow program=""{app}\node\node.exe"" profile=private"; Verb: runas; Flags: shellexec runhidden waituntilterminated; Tasks: firewall; Check: not IsAdminInstallMode
Filename: "{app}\Phone Deck.exe"; Parameters: "--startup"; Flags: nowait
Filename: "{app}\Phone Deck.exe"; Parameters: "pair"; Description: "Open Phone Deck and pair a phone"; Flags: postinstall nowait skipifsilent

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -Command ""Get-CimInstance Win32_Process | ? {{ $_.ExecutablePath -like '{app}\*' } | % {{ Stop-Process -Id $_.ProcessId -Force }"""; Flags: runhidden; RunOnceId: stop
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Phone Deck"""; Flags: runhidden; Check: IsAdminInstallMode; RunOnceId: fw
; installed just for you: the rule needs admin to remove, so ask only when it is really there
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Phone Deck"""; Verb: runas; Flags: shellexec runhidden waituntilterminated; Check: (not IsAdminInstallMode) and FirewallRuleThere; RunOnceId: fwuser

[UninstallDelete]
Type: filesandordirs; Name: "{app}"

[Code]
// the "Phone Deck" firewall rule exists (reading rules needs no admin; netsh answers 1 when none match)
function FirewallRuleThere(): Boolean;
var Code: Integer;
begin
  Result := Exec(ExpandConstant('{sys}\netsh.exe'), 'advfirewall firewall show rule name="Phone Deck"', '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
end;

// a running Phone Deck locks its files: stop it before copying (it is started again at the end)
function PrepareToInstall(var NeedsRestart: Boolean): String;
var Code: Integer;
begin
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -Command "Get-CimInstance Win32_Process | ? { $_.ExecutablePath -like ''' + ExpandConstant('{app}') + '\*'' } | % { Stop-Process -Id $_.ProcessId -Force }"',
    '', SW_HIDE, ewWaitUntilTerminated, Code);
  Result := '';
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if (CurUninstallStep = usPostUninstall) and DirExists(ExpandConstant('{userappdata}\PhoneDeck')) then
    // SuppressibleMsgBox: a silent uninstall (/SUPPRESSMSGBOXES) answers No and keeps the data.
    // (A plain MsgBox answered Yes there and deleted it: never again.)
    if (not UninstallSilent) and (SuppressibleMsgBox('Also delete your Phone Deck data (paired phones, buttons, settings)?' + #13#10 + 'Choose No to keep it for a later install.', mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) = IDYES) then
      DelTree(ExpandConstant('{userappdata}\PhoneDeck'), True, True, True);
end;
