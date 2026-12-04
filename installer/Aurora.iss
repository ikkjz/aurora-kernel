#ifndef MyVersion
#define MyVersion "1.4.0-pre"
#endif
#define AppName "Aurora"
#define AppPublisher "Aurora Kernel"
#define AppExe "Aurora.exe"

[Setup]
AppId={{7E59A7C0-45FA-4E8B-82CC-A72C614A42E4}
AppName={#AppName}
AppVersion={#MyVersion}
AppPublisher={#AppPublisher}
DefaultDirName={localappdata}\Programs\Aurora
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist
OutputBaseFilename=Aurora-Setup-{#MyVersion}-x64
SetupIconFile=..\winapp\Assets\Aurora.ico
UninstallDisplayIcon={app}\Aurora.ico
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
WizardSmallImageFile=..\assets\aurora-logo.png
WizardImageFile=..\assets\aurora-wizard.png
WizardImageBackColor=#10142F

[Languages]
Name: "chinesesimplified"; MessagesFile: "languages\ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "..\dist\windows-x64\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\dist\windows-x64\MicrosoftEdgeWebview2Setup.exe"; DestDir: "{tmp}"; Flags: onlyifdoesntexist
Source: "..\installer\languages\LICENSE-ChineseSimplified.txt"; DestDir: "{app}\licenses"; Flags: ignoreversion

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExe}"
Name: "{group}\卸载 {#AppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent

[Code]
function WebView2Installed(): Boolean;
var
  Key: String;
  VersionValue: Cardinal;
begin
  Key := 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  if RegQueryDWordValue(HKLM, Key, 'pv', VersionValue) or RegQueryDWordValue(HKCU, Key, 'pv', VersionValue) then
    Result := True
  else
  begin
    Key := 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
    Result := RegQueryDWordValue(HKLM, Key, 'pv', VersionValue) or RegQueryDWordValue(HKCU, Key, 'pv', VersionValue);
  end;
end;

function InitializeSetup(): Boolean;
var
  ResultCode: Integer;
begin
  Result := True;
  if not WebView2Installed() then
  begin
    if not FileExists(ExpandConstant('{tmp}\MicrosoftEdgeWebview2Setup.exe')) then
    begin
      MsgBox('安装包缺少 WebView2 引导程序，请手动下载：https://go.microsoft.com/fwlink/p/?LinkId=212470', mbError, MB_OK);
      Result := False;
      Exit;
    end;
    if not Exec(ExpandConstant('{tmp}\MicrosoftEdgeWebview2Setup.exe'), '/silent /install', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then
    begin
      if MsgBox('Microsoft Edge WebView2 Runtime 未能自动安装。请手动下载并安装：' + #13#10 +
        'https://go.microsoft.com/fwlink/p/?LinkId=212470', mbError, MB_OK) = IDOK then
      begin
        ShellExec('open', 'https://go.microsoft.com/fwlink/p/?LinkId=212470', '', '', SW_SHOWNORMAL, ewNoWait, ResultCode);
        Result := False;
      end
      else
        Result := False;
    end;
  end;
end;
