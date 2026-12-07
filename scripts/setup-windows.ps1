# Sets up this fork on a Windows machine so Claude Code can drive the real Zen browser:
# builds the server and the "Claude Bridge for Zen" extension, registers the server in
# extension mode in Claude's user config, installs the zen-browser skill, and strips the
# Marionette arguments left on Zen shortcuts by earlier versions of this script.
# Safe to run again. Never touches the Zen profile.
# Kept ASCII-only because Windows PowerShell 5.1 reads BOM-less scripts as ANSI.

param(
  [string]$HomeDir = $env:USERPROFILE,
  [string]$DesktopDir = [Environment]::GetFolderPath('Desktop'),
  [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'
$RepoPath = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

function Clear-MarionetteShortcuts {
  $wsh = New-Object -ComObject WScript.Shell
  $roots = @(
    $DesktopDir,
    (Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'),
    (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs')
  )
  foreach ($root in $roots) {
    foreach ($file in (Get-ChildItem $root -Recurse -Filter '*.lnk' -ErrorAction SilentlyContinue)) {
      $link = $wsh.CreateShortcut($file.FullName)
      if ($link.TargetPath -and (Split-Path $link.TargetPath -Leaf) -eq 'zen.exe' -and $link.Arguments -match '--marionette') {
        $link.Arguments = ''
        $link.Save()
        Write-Host "      Cleaned: $($file.FullName)"
      }
    }
  }
}

Write-Host '[1/5] Checking prerequisites'
foreach ($tool in 'node', 'npm') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
    throw "$tool not found. Install Node.js, then run this script again."
  }
}

if ($SkipBuild) {
  Write-Host '[2/5] Skipping build'
} else {
  Write-Host '[2/5] Building the server and the extension'
  Push-Location $RepoPath
  try {
    & npm.cmd ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }
    & npm.cmd run build:extension
    if ($LASTEXITCODE -ne 0) { throw 'npm run build:extension failed' }
  } finally {
    Pop-Location
  }
}
$serverPath = Join-Path $RepoPath 'dist\index.js'
$extensionPath = Join-Path $RepoPath 'dist\claude-bridge.xpi'
foreach ($built in $serverPath, $extensionPath) {
  if (-not (Test-Path $built)) {
    throw "Not built: $built is missing."
  }
}

Write-Host '[3/5] Registering zen-devtools in Claude config'
& node (Join-Path $PSScriptRoot 'setup-claude-config.mjs') (Join-Path $HomeDir '.claude.json') ($serverPath -replace '\\', '/')
if ($LASTEXITCODE -ne 0) { throw 'Could not update the Claude config' }

Write-Host '[4/5] Installing the zen-browser skill'
$skillDir = Join-Path $HomeDir '.claude\skills\zen-browser'
New-Item -ItemType Directory -Force $skillDir | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding($false)
$template = [IO.File]::ReadAllText((Join-Path $RepoPath 'setup\zen-browser-skill\SKILL.md'), $utf8)
[IO.File]::WriteAllText((Join-Path $skillDir 'SKILL.md'), $template.Replace('{{REPO_PATH}}', $RepoPath), $utf8)
Remove-Item (Join-Path $skillDir 'scripts\switch-zen.ps1') -ErrorAction SilentlyContinue

Write-Host '[5/5] Removing Marionette arguments from Zen shortcuts'
Clear-MarionetteShortcuts

Write-Host ''
Write-Host 'Done. Remaining manual steps:'
Write-Host '  1. In Zen, open about:config and set xpinstall.signatures.required to false.'
Write-Host '     The extension is not signed: without this, Zen removes it when it closes.'
Write-Host "  2. In about:addons, gear menu > Install Add-on From File, pick $extensionPath"
Write-Host '  3. Start a new Claude chat: a running chat keeps its old MCP config.'
