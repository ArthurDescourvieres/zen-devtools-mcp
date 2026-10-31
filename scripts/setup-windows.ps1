# Sets up this fork on a Windows machine so Claude Code can drive the real Zen browser:
# builds the server, registers it in Claude's user config, installs the zen-browser skill,
# creates a "Zen (Claude)" shortcut with the remote control ports open and adds an orange
# frame to the Zen profile, shown only while those ports are open.
# Safe to run again. In the Zen profile, only adds that frame to chrome\userChrome.css.
# Kept ASCII-only because Windows PowerShell 5.1 reads BOM-less scripts as ANSI.

param(
  [string]$ZenPath,
  [string]$HomeDir = $env:USERPROFILE,
  [string]$DesktopDir = [Environment]::GetFolderPath('Desktop'),
  [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'
$RepoPath = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$ShortcutArguments = '--marionette --remote-debugging-port=9222'

function Find-ZenShortcut {
  $wsh = New-Object -ComObject WScript.Shell
  $roots = @(
    (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'),
    (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs')
  )
  foreach ($root in $roots) {
    foreach ($file in (Get-ChildItem $root -Recurse -Filter '*.lnk' -ErrorAction SilentlyContinue)) {
      $target = $wsh.CreateShortcut($file.FullName).TargetPath
      if ($target -and (Split-Path $target -Leaf) -eq 'zen.exe') {
        return $file
      }
    }
  }
  return $null
}

function Get-ShortcutAumid([System.IO.FileInfo]$File) {
  $shell = New-Object -ComObject Shell.Application
  return $shell.Namespace($File.DirectoryName).ParseName($File.Name).ExtendedProperty('System.AppUserModel.ID')
}

function Set-ShortcutAumid([string]$Path, [string]$Aumid) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

public static class ShortcutAumid {
  [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
  class ShellLink {}

  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
  interface IPropertyStore {
    void GetCount(out uint count);
    void GetAt(uint index, out PropertyKey key);
    void GetValue(ref PropertyKey key, out PropVariant value);
    void SetValue(ref PropertyKey key, ref PropVariant value);
    void Commit();
  }

  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  struct PropertyKey {
    public Guid fmtid;
    public uint pid;
  }

  [StructLayout(LayoutKind.Explicit)]
  struct PropVariant {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr pointer;
  }

  [DllImport("ole32.dll")]
  static extern int PropVariantClear(ref PropVariant value);

  public static void Set(string path, string aumid) {
    object link = new ShellLink();
    ((IPersistFile)link).Load(path, 2);
    var store = (IPropertyStore)link;
    var key = new PropertyKey { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 };
    var value = new PropVariant { vt = 31, pointer = Marshal.StringToCoTaskMemUni(aumid) };
    store.SetValue(ref key, ref value);
    store.Commit();
    PropVariantClear(ref value);
    ((IPersistFile)link).Save(path, true);
  }
}
'@
  [ShortcutAumid]::Set($Path, $Aumid)
}

Write-Host '[1/6] Checking prerequisites'
foreach ($tool in 'node', 'npm') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
    throw "$tool not found. Install Node.js, then run this script again."
  }
}

$zenShortcut = Find-ZenShortcut
if (-not $ZenPath -and $zenShortcut) {
  $ZenPath = (New-Object -ComObject WScript.Shell).CreateShortcut($zenShortcut.FullName).TargetPath
}
if (-not $ZenPath -or -not (Test-Path $ZenPath)) {
  throw 'zen.exe not found. Run again with -ZenPath "C:\path\to\zen.exe".'
}
Write-Host "      Zen: $ZenPath"

if ($SkipBuild) {
  Write-Host '[2/6] Skipping build'
} else {
  Write-Host '[2/6] Building the server'
  Push-Location $RepoPath
  try {
    & npm.cmd ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'npm run build failed' }
  } finally {
    Pop-Location
  }
}
$serverPath = Join-Path $RepoPath 'dist\index.js'
if (-not (Test-Path $serverPath)) {
  throw "Server not built: $serverPath is missing."
}

Write-Host '[3/6] Registering zen-devtools in Claude config'
& node (Join-Path $PSScriptRoot 'setup-claude-config.mjs') (Join-Path $HomeDir '.claude.json') ($serverPath -replace '\\', '/')
if ($LASTEXITCODE -ne 0) { throw 'Could not update the Claude config' }

Write-Host '[4/6] Installing the zen-browser skill'
$skillDir = Join-Path $HomeDir '.claude\skills\zen-browser'
New-Item -ItemType Directory -Force $skillDir | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding($false)
$template = [IO.File]::ReadAllText((Join-Path $RepoPath 'setup\zen-browser-skill\SKILL.md'), $utf8)
[IO.File]::WriteAllText((Join-Path $skillDir 'SKILL.md'), $template.Replace('{{REPO_PATH}}', $RepoPath), $utf8)
foreach ($folder in 'scripts', 'assets') {
  Copy-Item (Join-Path $RepoPath "setup\zen-browser-skill\$folder") $skillDir -Recurse -Force
}

Write-Host '[5/6] Creating the "Zen (Claude)" shortcut'
$shortcutPath = Join-Path $DesktopDir 'Zen (Claude).lnk'
$wsh = New-Object -ComObject WScript.Shell
$link = $wsh.CreateShortcut($shortcutPath)
$link.TargetPath = $ZenPath
$link.Arguments = $ShortcutArguments
$link.WorkingDirectory = Split-Path $ZenPath
$link.IconLocation = "$(Join-Path $skillDir 'assets\zen-claude.ico'),0"
$link.Save()

$aumid = if ($zenShortcut) { Get-ShortcutAumid $zenShortcut } else { $null }
if ($aumid) {
  Set-ShortcutAumid $shortcutPath $aumid
  Write-Host "      Taskbar ID: $aumid"
} else {
  Write-Warning 'Zen taskbar ID not found: the shortcut may show as a second taskbar icon.'
}

Write-Host '[6/6] Adding the orange frame to the Zen profile'
$sessionFile = Get-ChildItem (Join-Path $env:APPDATA 'zen\Profiles') -Recurse -Depth 1 -Filter 'zen-sessions.jsonlz4' -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($sessionFile) {
  $chromeDir = Join-Path $sessionFile.DirectoryName 'chrome'
  New-Item -ItemType Directory -Force $chromeDir | Out-Null
  $userChrome = Join-Path $chromeDir 'userChrome.css'
  $existing = if (Test-Path $userChrome) { [IO.File]::ReadAllText($userChrome, $utf8) } else { '' }
  if ($existing -notmatch 'remotecontrol') {
    $frame = [IO.File]::ReadAllText((Join-Path $RepoPath 'setup\zen-browser-skill\userChrome.css'), $utf8)
    [IO.File]::WriteAllText($userChrome, $existing + $frame, $utf8)
  }
  Write-Host "      Profile: $($sessionFile.DirectoryName)"
  $prefs = Join-Path $sessionFile.DirectoryName 'prefs.js'
  if (-not (Select-String -LiteralPath $prefs -SimpleMatch '"toolkit.legacyUserProfileCustomizations.stylesheets", true' -Quiet)) {
    Write-Warning 'For the frame to show, set toolkit.legacyUserProfileCustomizations.stylesheets to true in about:config.'
  }
} else {
  Write-Warning 'Zen profile not found: open Zen once, then run this script again to add the orange frame.'
}

Write-Host ''
Write-Host 'Done. Remaining manual steps:'
Write-Host '  1. Close Zen, then open it with the "Zen (Claude)" desktop shortcut.'
Write-Host '  2. Optional: right-click that shortcut and pin it to the taskbar, replacing the old Zen icon.'
Write-Host '  3. Start a new Claude chat: a running chat keeps its old MCP config.'
