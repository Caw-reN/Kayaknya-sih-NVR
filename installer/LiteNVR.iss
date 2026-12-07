; LiteNVR Windows Installer Script (Inno Setup 6 / 7)
; Builds a single Next -> Next -> Finish Setup .exe with embedded UI, go2rtc, and rclone.

#define MyAppName "LiteNVR"
#define MyAppVersion "1.0.1"
#define MyAppPublisher "LiteNVR"
#define MyAppURL "https://github.com/Caw-reN/Kayaknya-sih-NVR"

[Setup]
AppId={{8D6E4A2F-5C91-4B3D-9E71-2A8F91E3C401}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
DefaultDirName={autopf}\{#MyAppName}
DefaultGroupName={#MyAppName}
AllowNoIcons=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist-installer
OutputBaseFilename=LiteNVR-Setup-{#MyAppVersion}
SetupIconFile=LiteNVR.ico
UninstallDisplayIcon={app}\LiteNVR.ico
UninstallDisplayName={#MyAppName} {#MyAppVersion}
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
CloseApplications=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Buat shortcut LiteNVR di Desktop"; GroupDescription: "Shortcut:"
Name: "autostart"; Description: "Jalankan LiteNVR otomatis di latar belakang 24/7 saat Windows login"; GroupDescription: "Pengaturan Sistem:"
Name: "firewall"; Description: "Izinkan akses dari HP & PC lain di jaringan LAN (Buka Firewall port 8080)"; GroupDescription: "Pengaturan Sistem:"

[Dirs]
Name: "{commonappdata}\LiteNVR"; Permissions: users-modify
Name: "{commonappdata}\LiteNVR\data"; Permissions: users-modify
Name: "{commonappdata}\LiteNVR\configs"; Permissions: users-modify
Name: "{commonappdata}\LiteNVR\storage"; Permissions: users-modify

[Files]
Source: "..\dist-installer\stage\nvr.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\bin\go2rtc.exe"; DestDir: "{app}\bin"; Flags: ignoreversion
Source: "..\bin\rclone.exe"; DestDir: "{app}\bin"; Flags: ignoreversion
Source: "LiteNVR.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "Open-LiteNVR.bat"; DestDir: "{app}"; Flags: ignoreversion
Source: "Stop-LiteNVR.bat"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\LiteNVR Dashboard"; Filename: "{app}\Open-LiteNVR.bat"; IconFilename: "{app}\LiteNVR.ico"; Comment: "Buka Dashboard LiteNVR di Browser (http://localhost:8080)"
Name: "{group}\Hentikan Server LiteNVR"; Filename: "{app}\Stop-LiteNVR.bat"; IconFilename: "{app}\LiteNVR.ico"; Comment: "Hentikan proses background LiteNVR & go2rtc"
Name: "{group}\Folder Data & Log LiteNVR"; Filename: "{commonappdata}\LiteNVR"; Comment: "Buka folder database, log, dan rekaman default"
Name: "{group}\Uninstall LiteNVR"; Filename: "{uninstallexe}"
Name: "{autodesktop}\LiteNVR"; Filename: "{app}\Open-LiteNVR.bat"; IconFilename: "{app}\LiteNVR.ico"; Tasks: desktopicon; Comment: "Buka LiteNVR Web Dashboard"

[Run]
; Open Windows Firewall TCP 8080 so LAN PCs and phones can access LiteNVR
Filename: "netsh.exe"; Parameters: "advfirewall firewall delete rule name=""LiteNVR Web Server (TCP 8080)"""; Flags: runhidden; Tasks: firewall
Filename: "netsh.exe"; Parameters: "advfirewall firewall add rule name=""LiteNVR Web Server (TCP 8080)"" dir=in action=allow protocol=TCP localport=8080 profile=any"; Flags: runhidden; Tasks: firewall

; Register Background Auto-Start via Windows Task Scheduler (runs hidden without CMD window)
Filename: "schtasks.exe"; Parameters: "/Create /TN ""LiteNVR Background Service"" /TR ""\""{app}\nvr.exe\"""" /SC ONLOGON /RL HIGHEST /F"; Flags: runhidden; Tasks: autostart

; Start LiteNVR silently & open Dashboard in default browser on Finish
Filename: "{app}\Open-LiteNVR.bat"; Description: "Jalankan LiteNVR di latar belakang dan buka Dashboard sekarang"; Flags: nowait postinstall skipifsilent runhidden

[UninstallRun]
Filename: "taskkill.exe"; Parameters: "/F /IM nvr.exe"; Flags: runhidden; RunOnceId: "KillNVR"
Filename: "taskkill.exe"; Parameters: "/F /IM go2rtc.exe"; Flags: runhidden; RunOnceId: "KillGo2RTC"
Filename: "schtasks.exe"; Parameters: "/Delete /TN ""LiteNVR Background Service"" /F"; Flags: runhidden; RunOnceId: "DelTask"
Filename: "netsh.exe"; Parameters: "advfirewall firewall delete rule name=""LiteNVR Web Server (TCP 8080)"""; Flags: runhidden; RunOnceId: "DelFirewall"

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  // Stop any existing LiteNVR / go2rtc instances before upgrading files
  Exec('taskkill.exe', '/F /IM nvr.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Exec('taskkill.exe', '/F /IM go2rtc.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Sleep(500);
  Result := '';
end;

