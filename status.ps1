# One glance at the whole RINZE stack. ASCII only (PS 5.1 reads .ps1 as ANSI).
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File status.ps1

$root = '%USERPROFILE%\desktop-rinze'
$shared = Join-Path $root 'shared'

function Check-Port([int]$port) {
    $c = New-Object System.Net.Sockets.TcpClient
    try {
        $c.Connect('127.0.0.1', $port)
        $c.Close()
        return $true
    } catch {
        $c.Dispose()
        return $false
    }
}

Write-Output '=== services ==='
$svc = @(
    @(11600, 'llama.cpp (GPU)'),
    @(11500, 'brain'),
    @(8088, 'Irodori TTS'),
    @(3080, 'DSH web')
)
foreach ($s in $svc) {
    $ok = Check-Port $s[0]
    $state = if ($ok) { 'up' } else { 'DOWN' }
    Write-Output ('  {0,-14} :{1,-6} {2}' -f $s[1], $s[0], $state)
}

Write-Output ''
Write-Output '=== processes ==='
foreach ($n in @('airi', 'node')) {
    $p = Get-Process $n -ErrorAction SilentlyContinue
    Write-Output ('  {0,-8} {1} running' -f $n, $p.Count)
}

Write-Output ''
Write-Output '=== resources ==='
$os = Get-CimInstance Win32_OperatingSystem
Write-Output ('  RAM free   {0} GB / {1} GB' -f [math]::Round($os.FreePhysicalMemory / 1MB, 1), [math]::Round($os.TotalVisibleMemorySize / 1MB, 1))
$pf = Get-CimInstance Win32_PageFileUsage -ErrorAction SilentlyContinue
if ($pf) { Write-Output ('  pagefile   {0} MB' -f $pf.CurrentUsage) }
$nv = & nvidia-smi --query-gpu=memory.used,memory.total --format=csv,noheader 2>$null
if ($nv) { Write-Output ('  VRAM       ' + $nv.Trim()) }

Write-Output ''
Write-Output '=== brain ==='
try {
    $auth = @{}
    $tokenPath = Join-Path $shared 'brain.token'
    if (Test-Path $tokenPath) {
        $auth['Authorization'] = 'Bearer ' + ((Get-Content $tokenPath -Raw -Encoding UTF8).Trim())
    }
    $stats = Invoke-RestMethod -Uri 'http://127.0.0.1:11500/stats' -Headers $auth -TimeoutSec 5
    Write-Output ('  local  calls={0} avg={1} ms' -f $stats.local.calls, $stats.local.avgMs)
    Write-Output ('  cloud  calls={0} avg={1} ms' -f $stats.cloud.calls, $stats.cloud.avgMs)
    Write-Output ('  failed {0}' -f $stats.failed)
} catch {
    Write-Output '  (not reachable)'
}

Write-Output ''
Write-Output '=== safety switches ==='
foreach ($f in @('hands.stop', 'hands.dryrun', 'eye.pause', 'keepawake.stop')) {
    $p = Join-Path $shared $f
    $mark = if (Test-Path $p) { 'ON' } else { 'off' }
    Write-Output ('  {0,-16} {1}' -f $f, $mark)
}

Write-Output ''
Write-Output '=== latest ==='
$eye = Join-Path $shared 'eye.json'
if (Test-Path $eye) {
    try {
        $j = Get-Content $eye -Raw -Encoding UTF8 | ConvertFrom-Json
        Write-Output ('  eye saw {0} frames, latest: {1}' -f $j.stats.seen, $j.observations[-1].text)
    } catch { }
}
$tr = Join-Path $shared 'transcript.jsonl'
if (Test-Path $tr) {
    $last = Get-Content $tr -Tail 1 -Encoding UTF8
    if ($last) {
        try {
            $o = $last | ConvertFrom-Json
            Write-Output ('  last talk [{0}] {1} -> {2}' -f $o.via, $o.user, $o.assistant)
        } catch { }
    }
}
