; Quasnooze Windows Alpha Installer (Inno Setup 6)
; Per-user installation: NO administrator rights required.
; Supports spaces & Unicode paths, in-place upgrades preserving user data,
; repair reinstall, and clean uninstall with explicit user-data preservation.
; NOTE: Development Alpha builds are UNSIGNED until a legitimate publisher
; code-signing certificate is configured. Never fabricate signatures.

#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
#endif
#ifndef StageDir
  #define StageDir "..\..\build\win-stage"
#endif
#ifndef OutDir
  #define OutDir "..\..\dist"
#endif

[Setup]
AppId={{8F54D45F-7C64-4821-9A2D-5C08D9F62A11}
AppName=Quasnooze
AppVersion={#MyAppVersion}
AppVerName=Quasnooze {#MyAppVersion} (Alpha — Unsigned Development Build)
AppPublisher=Quasynvo
AppPublisherURL=https://github.com/Quasynvo/Quasnooze
AppSupportURL=https://github.com/Quasynvo/Quasnooze/issues
DefaultDirName={localappdata}\Programs\Quasnooze
DefaultGroupName=Quasnooze
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutDir}
OutputBaseFilename=Quasnooze-Setup-{#MyAppVersion}-win-x64
SetupIconFile={#StageDir}\desktop\quasnooze.ico
UninstallDisplayIcon={app}\desktop\quasnooze.ico
UninstallDisplayName=Quasnooze {#MyAppVersion} (Alpha)
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no
InfoBeforeFile=ALPHA-NOTICE.txt

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"; GroupDescription: "Additional shortcuts:"
Name: "startup"; Description: "Start Quasnooze automatically when I sign in to Windows"; GroupDescription: "Startup:"; Flags: unchecked

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Quasnooze"; Filename: "{app}\Quasnooze.exe"; Parameters: "--no-browser"; IconFilename: "{app}\desktop\quasnooze.ico"; Comment: "Launch Quasnooze local-first assistant (tray icon; dashboard opens from the tray menu)"
Name: "{group}\Quasnooze Setup Wizard"; Filename: "{app}\Quasnooze.exe"; IconFilename: "{app}\desktop\quasnooze.ico"
Name: "{group}\Uninstall Quasnooze"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Quasnooze"; Filename: "{app}\Quasnooze.exe"; Parameters: "--no-browser"; IconFilename: "{app}\desktop\quasnooze.ico"; Tasks: desktopicon
Name: "{userstartup}\Quasnooze"; Filename: "{app}\Quasnooze.exe"; Parameters: "--no-browser"; IconFilename: "{app}\desktop\quasnooze.ico"; Tasks: startup

[Run]
Filename: "{app}\Quasnooze.exe"; Parameters: "--no-browser"; Description: "Launch Quasnooze now (tray icon; dashboard opens from the tray menu)"; Flags: nowait postinstall skipifsilent

[Code]
procedure StopRunningQuasnooze();
var
  ExePath: String;
  ResultCode: Integer;
begin
  ExePath := ExpandConstant('{app}\Quasnooze.exe');
  if FileExists(ExePath) then
  begin
    Exec(ExePath, '--stop', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    Sleep(500);
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  StopRunningQuasnooze();
  Result := '';
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  DataDir: String;
  KeepFlag: String;
begin
  if CurUninstallStep = usUninstall then
  begin
    StopRunningQuasnooze();
  end;
  if CurUninstallStep = usPostUninstall then
  begin
    DataDir := ExpandConstant('{localappdata}\Quasnooze');
    KeepFlag := ExpandConstant('{param:KEEPDATA|1}');
    if DirExists(DataDir) then
    begin
      if WizardSilent then
      begin
        if KeepFlag = '0' then
          DelTree(DataDir, True, True, True);
      end
      else
      begin
        if MsgBox(
          'Do you also want to delete your Quasnooze personal data (memories, tasks, reminders, calibration settings, and logs)?' + #13#10 + #13#10 +
          'Location: ' + DataDir + #13#10 + #13#10 +
          'Choose NO (recommended) to keep your data for a future reinstall or upgrade.',
          mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
        begin
          DelTree(DataDir, True, True, True);
        end;
      end;
    end;
  end;
end;
