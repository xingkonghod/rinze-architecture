# Start the Irodori TTS server (voice ON) plus the CORS proxy that AIRI talks to.
# Costs about 2.5 GB of VRAM once the model loads, so run voice-off.ps1
# before gaming or watching 4K video.
# ASCII only (PS 5.1 reads .ps1 as ANSI).

$root = '%USERPROFILE%\Irodori-TTS-Server'
$py = Join-Path $root '.venv\Scripts\python.exe'
$log = Join-Path $env:TEMP 'irodori.log'
$err = Join-Path $env:TEMP 'irodori-err.log'
$brainDir = '%USERPROFILE%\desktop-rinze'

function Test-Port([int]$port) {
    $c = New-Object System.Net.Sockets.TcpClient
    try { $c.Connect('127.0.0.1', $port); $c.Close(); return $true } catch { $c.Dispose(); return $false }
}

if (-not (Test-Path $py)) { Write-Output 'Irodori venv not found.'; exit 1 }

# --- 1. Irodori on 8088 ---
if (Test-Port 8088) {
    Write-Output 'TTS already up on :8088'
} else {
    # HuggingFace needs the proxy on this machine
    $env:HTTPS_PROXY = 'http://127.0.0.1:7897'
    $env:HTTP_PROXY = 'http://127.0.0.1:7897'

    # NOTE: must run as a module. Smart App Control blocks the venv's
    # irodori-openai-tts.exe ("An Application Control policy has blocked this file").
    Start-Process -FilePath $py -ArgumentList '-m', 'irodori_openai_tts' -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $log -RedirectStandardError $err | Out-Null

    $up = $false
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Seconds 2
        if (Test-Port 8088) { $up = $true; break }
    }
    if (-not $up) {
        Write-Output 'TTS did not come up. Check:'
        Write-Output $err
        exit 1
    }
    Write-Output 'TTS is up on :8088 (model loads on first request, about 60-100 s)'
}

# --- 2. CORS proxy on 8089 (AIRI cannot call Irodori directly: no CORS headers) ---
if (Test-Port 8089) {
    Write-Output 'CORS proxy already up on :8089'
} else {
    Start-Process -FilePath 'node' -ArgumentList 'tts-cors.js' -WorkingDirectory $brainDir -WindowStyle Hidden
    Start-Sleep -Seconds 2
    if (Test-Port 8089) {
        Write-Output 'CORS proxy is up on :8089  ->  point AIRI at http://127.0.0.1:8089/v1'
    } else {
        Write-Output 'CORS proxy failed to start. Run: node tts-cors.js'
    }
}
