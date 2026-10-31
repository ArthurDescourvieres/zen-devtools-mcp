# Bascule Zen entre le mode normal et le mode pilotable par Claude.
# Zen ne peut tourner qu'une fois par profil : changer de mode impose de le fermer puis de le rouvrir.
# La fermeture passe par la fenetre, jamais par un arret force, pour que Zen enregistre sa session.
param(
    [ValidateSet('claude', 'normal')]
    [string]$Mode = 'claude'
)

$shortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Zen (Claude).lnk'
$zenPath = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut).TargetPath
if (-not $zenPath -or -not (Test-Path $zenPath)) {
    Write-Output "ECHEC: zen.exe introuvable via le raccourci $shortcut. Relancer scripts\setup-windows.ps1."
    exit 5
}
$claudeArgs = '--marionette', '--remote-debugging-port=9222'
$marionettePort = 2828
$closeTimeoutSeconds = 30
$startTimeoutSeconds = 45

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class ZenWindows {
    delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder name, int size);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);

    public static int Count(uint[] pids) {
        var set = new HashSet<uint>(pids);
        int count = 0;
        EnumWindows((hWnd, _) => {
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            if (!set.Contains(pid) || !IsWindowVisible(hWnd) || GetWindowTextLength(hWnd) == 0) return true;
            var name = new StringBuilder(64);
            GetClassName(hWnd, name, name.Capacity);
            if (name.ToString() == "MozillaWindowClass") count++;
            return true;
        }, IntPtr.Zero);
        return count;
    }
}
'@

function Test-Pilotable {
    [bool](Get-NetTCPConnection -State Listen -LocalPort $marionettePort -ErrorAction SilentlyContinue)
}

function Get-ZenProcesses {
    Get-CimInstance Win32_Process -Filter "Name='zen.exe'" | Where-Object { $_.CommandLine -notmatch '-contentproc' }
}

function Close-Zen {
    $pids = @(Get-Process zen -ErrorAction SilentlyContinue | ForEach-Object { [uint32]$_.Id })
    if ($pids.Count -eq 0) { return }

    # Fermer plusieurs fenetres une a une ne restaurerait que la derniere.
    $windows = [ZenWindows]::Count($pids)
    if ($windows -gt 1) {
        Write-Output "REFUSE: $windows fenetres Zen ouvertes. Les onglets des autres fenetres ne seraient pas restaures : demander a l'utilisateur de n'en garder qu'une."
        exit 2
    }

    Get-Process zen | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { [void]$_.CloseMainWindow() }

    $deadline = (Get-Date).AddSeconds($closeTimeoutSeconds)
    while (Get-ZenProcesses) {
        if ((Get-Date) -gt $deadline) {
            Write-Output "ECHEC: Zen ne s'est pas ferme en $closeTimeoutSeconds s (une boite de dialogue l'attend peut-etre). Aucun arret force : demander a l'utilisateur de le fermer."
            exit 3
        }
        Start-Sleep -Milliseconds 500
    }
}

$running = [bool](Get-ZenProcesses)
$pilotable = Test-Pilotable

if ($Mode -eq 'claude' -and $pilotable) {
    Write-Output 'OK: Zen est deja en mode Claude.'
    exit 0
}
if ($Mode -eq 'normal' -and $running -and -not $pilotable) {
    Write-Output 'OK: Zen est deja en mode normal.'
    exit 0
}

if ($running) { Close-Zen }

if ($Mode -eq 'claude') {
    Start-Process -FilePath $zenPath -ArgumentList $claudeArgs
    $deadline = (Get-Date).AddSeconds($startTimeoutSeconds)
    while (-not (Test-Pilotable)) {
        if ((Get-Date) -gt $deadline) {
            Write-Output "ECHEC: le port $marionettePort n'est pas ouvert apres $startTimeoutSeconds s."
            exit 4
        }
        Start-Sleep -Milliseconds 500
    }
    Write-Output 'OK: Zen relance en mode Claude.'
} else {
    Start-Process -FilePath $zenPath
    Write-Output 'OK: Zen relance en mode normal.'
}
