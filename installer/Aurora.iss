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
Source: "..\dist\windows-x64\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "MicrosoftEdgeWebview2Setup.exe"
Source: "..\dist\webview2\MicrosoftEdgeWebview2Setup.exe"; DestDir: "{tmp}"; Flags: dontcopy
Source: "..\installer\languages\LICENSE-ChineseSimplified.txt"; DestDir: "{app}\licenses"; Flags: ignoreversion

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExe}"
Name: "{group}\卸载 {#AppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent

[Code]
const
  WebView2ClientKey = '\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  WebView2DownloadUrl = 'https://go.microsoft.com/fwlink/p/?LinkId=212470';

function WebView2Installed(): Boolean;
var
  Version: String;
begin
  Result := False;
  if RegQueryStringValue(HKLM, 'SOFTWARE\WOW6432Node' + WebView2ClientKey, 'pv', Version) and (Version <> '') then
    Result := True
  else if RegQueryStringValue(HKLM, 'SOFTWARE' + WebView2ClientKey, 'pv', Version) and (Version <> '') then
    Result := True
  else if RegQueryStringValue(HKCU, 'Software' + WebView2ClientKey, 'pv', Version) and (Version <> '') then
    Result := True;
end;

function InitializeSetup(): Boolean;
var
  ResultCode: Integer;
  Bootstrapper: String;
begin
  Result := True;
  if WebView2Installed() then
    Exit;

  ExtractTemporaryFile('MicrosoftEdgeWebview2Setup.exe');
  Bootstrapper := ExpandConstant('{tmp}\MicrosoftEdgeWebview2Setup.exe');
  if not FileExists(Bootstrapper) then
  begin
    MsgBox('安装包缺少 WebView2 引导程序，请手动下载安装：' + #13#10 + WebView2DownloadUrl, mbError, MB_OK);
    Result := False;
    Exit;
  end;

  if not Exec(Bootstrapper, '/silent /install', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then
  begin
    if MsgBox('Microsoft Edge WebView2 Runtime 未能自动安装。是否打开下载页面？' + #13#10 + WebView2DownloadUrl,
      mbError, MB_YESNO) = IDYES then
      ShellExec('open', WebView2DownloadUrl, '', '', SW_SHOWNORMAL, ewNoWait, ResultCode);
    Result := False;
    Exit;
  end;

  if not WebView2Installed() then
  begin
    MsgBox('WebView2 安装程序已运行，但仍未检测到运行时。请重启后重试，或手动下载安装：' + #13#10 + WebView2DownloadUrl,
      mbError, MB_OK);
    Result := False;
  end;
end;
