# Keep the machine awake: no screen off, no sleep.
# ASCII only (PS 5.1 reads .ps1 as ANSI).
#
# Stops when shared/keepawake.stop exists, or when this process is killed.

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class AW {
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern uint SetThreadExecutionState(uint flags);
}
'@

$root = '%USERPROFILE%\desktop-rinze'
$stopFile = Join-Path $root 'shared\keepawake.stop'
$logFile = Join-Path $root 'shared\keepawake.log'

# ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED
$flags = 0x80000000 -bor 0x00000001 -bor 0x00000002

function Write-Log([string]$msg) {
    $line = "{0}`t{1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
    try { Add-Content -Path $logFile -Value $line -Encoding UTF8 } catch { }
}

Write-Log "keepawake started (flags=0x$('{0:X}' -f $flags))"

while ($true) {
    if (Test-Path $stopFile) {
        [void][AW]::SetThreadExecutionState(0x80000000)
        Write-Log "stop file found, released"
        break
    }
    $r = [AW]::SetThreadExecutionState($flags)
    if ($r -eq 0) { Write-Log "SetThreadExecutionState returned 0 (call failed)" }
    Start-Sleep -Seconds 30
}

Write-Log "keepawake exited"
