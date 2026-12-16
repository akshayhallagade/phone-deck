; Phone Deck installer (Inno Setup 6). Build it with installer\build.ps1, which first gathers the files into installer\stage.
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
OutputDir=..\dist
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
Name: desktopicon; Description: "Create a desktop shortcut"

[Files]
Source: "stage\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Phone Deck"; Filename: "{app}\Phone Deck.exe"; Comment: "Phone Deck settings"
Name: "{autodesktop}\Phone Deck"; Filename: "{app}\Phone Deck.exe"; Tasks: desktopicon

[Run]
; allow Phone Deck's own node.exe on home (private) networks, only when installing as admin
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall add rule name=""Phone Deck"" dir=in action=allow program=""{app}\node\node.exe"" profile=private"; Flags: runhidden; Check: IsAdminInstallMode
Filename: "{sys}\wscript.exe"; Parameters: """{code:StartupFile}"""; Flags: nowait; Tasks: startup
Filename: "{sys}\wscript.exe"; Parameters: """{app}\start-hidden.vbs"""; Flags: nowait; Check: not WizardIsTaskSelected('startup')
Filename: "{app}\Phone Deck.exe"; Parameters: "pair"; Description: "Open Phone Deck and pair a phone"; Flags: postinstall nowait skipifsilent

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -Command ""Get-CimInstance Win32_Process | ? {{ $_.ExecutablePath -like '{app}\*' } | % {{ Stop-Process -Id $_.ProcessId -Force }"""; Flags: runhidden; RunOnceId: stop
Filename: "{sys}\netsh.exe"; Parameters: "advfirewall firewall delete rule name=""Phone Deck"""; Flags: runhidden; Check: IsAdminInstallMode; RunOnceId: fw

[UninstallDelete]
Type: filesandordirs; Name: "{app}"

[Code]
function StartupFile(Param: String): String;
begin
  Result := ExpandConstant('{userstartup}\Phone Deck.vbs');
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

procedure CurStepChanged(CurStep: TSetupStep);
var Line: String;
begin
  if CurStep = ssPostInstall then
  begin
    Line := 'CreateObject("WScript.Shell").Run """' + ExpandConstant('{app}\node\node.exe') + '"" ""' + ExpandConstant('{app}\app\src\run.js') + '"" --no-open", 0, False';
    // start at sign-in (also how "Restart" in the tray works)
    if WizardIsTaskSelected('startup') then SaveStringToFile(StartupFile(''), Line + #13#10, False);
    SaveStringToFile(ExpandConstant('{app}\start-hidden.vbs'), Line + #13#10, False);
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var Txt: AnsiString;
begin
  // remove start-at-sign-in only if it starts THIS copy (another Phone Deck, e.g. a developer copy, keeps its own)
  if (CurUninstallStep = usUninstall) and LoadStringFromFile(StartupFile(''), Txt) and (Pos(Lowercase(ExpandConstant('{app}')), Lowercase(String(Txt))) > 0) then
    DeleteFile(StartupFile(''));
  if (CurUninstallStep = usPostUninstall) and DirExists(ExpandConstant('{userappdata}\PhoneDeck')) then
    // SuppressibleMsgBox: a silent uninstall (/SUPPRESSMSGBOXES) answers No and keeps the data.
    // (A plain MsgBox answered Yes there and deleted it: never again.)
    if (not UninstallSilent) and (SuppressibleMsgBox('Also delete your Phone Deck data (paired phones, buttons, settings)?' + #13#10 + 'Choose No to keep it for a later install.', mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) = IDYES) then
      DelTree(ExpandConstant('{userappdata}\PhoneDeck'), True, True, True);
end;
