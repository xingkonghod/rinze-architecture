# Smoke test for the RINZE stack. ASCII only (PS 5.1 reads .ps1 as ANSI).
# Read-only checks: no model requests, no restarts, no writes. Safe anytime.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File selftest.ps1

$root = '%USERPROFILE%\desktop-rinze'
$pass = 0
$fail = 0

function Say([bool]$ok, [string]$name, [string]$detail) {
    if ($ok) { $script:pass++ } else { $script:fail++ }
    $tag = if ($ok) { 'PASS' } else { 'FAIL' }
    Write-Output ("  [{0}] {1}  {2}" -f $tag, $name, $detail)
}

function Test-Port([int]$port) {
    $c = New-Object System.Net.Sockets.TcpClient
    try { $c.Connect('127.0.0.1', $port); $c.Close(); return $true }
    catch { $c.Dispose(); return $false }
}

Write-Output '=== 1. services ==='
foreach ($p in @(@(11600,'llama.cpp'),@(11500,'brain'),@(8088,'TTS'),@(8089,'TTS proxy'),@(3080,'DSH'))) {
    Say (Test-Port $p[0]) $p[1] (":{0}" -f $p[0])
}

Write-Output ''
Write-Output '=== 2. config.json ==='
$cfgPath = Join-Path $root 'config.json'
$cfg = $null
try { $cfg = Get-Content $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { }
Say ($cfg -ne $null) 'config.json readable' $cfgPath
$h = $null
try { $h = Invoke-RestMethod -Uri 'http://127.0.0.1:11500/health' -TimeoutSec 5 } catch { }
if ($cfg -ne $null -and $h -ne $null) {
    Say ($h.ok -eq $true) 'brain /health ok' ''
    $m = [string]$cfg.local.model
    Say ([string]$h.local.model -eq $m) 'brain model matches config.json' ("health={0} cfg={1}" -f $h.local.model, $m)
    Say ([string]$h.route -eq [string]$cfg.brain.route) 'brain route matches config.json' ("health={0} cfg={1}" -f $h.route, $cfg.brain.route)
} else {
    Say $false 'brain /health' 'unreachable'
}

Write-Output ''
Write-Output '=== 3. sites.json ==='
try {
    $sites = Get-Content (Join-Path $root 'sites.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $count = ($sites.PSObject.Properties | Where-Object { $_.Name -notlike '_*' }).Count
    Say ($count -ge 5) 'sites.json loaded' ("{0} entries" -f $count)
} catch {
    Say $false 'sites.json' ($_.Exception.Message)
}

Write-Output ''
Write-Output '=== 4. safety switches ==='
foreach ($f in @('hands.stop','hands.dryrun','eye.pause')) {
    $on = Test-Path (Join-Path $root ("shared\" + $f))
    Write-Output ("  [INFO] {0} {1}" -f $f, $(if ($on) { 'ON' } else { 'off' }))
}

Write-Output ''
Write-Output '=== 5. resources ==='
$os = Get-CimInstance Win32_OperatingSystem
$ram = [math]::Round($os.FreePhysicalMemory / 1MB, 1)
Say ($ram -gt 1.0) 'RAM headroom' ("{0} GB free" -f $ram)
$nv = (& nvidia-smi --query-gpu=memory.used,memory.total --format=csv,noheader 2>$null)
if ($nv) { Write-Output ("  [INFO] VRAM " + $nv.Trim()) }

Write-Output ''
Write-Output ("=== {0} passed, {1} failed ===" -f $pass, $fail)
if ($fail -gt 0) { exit 1 }
