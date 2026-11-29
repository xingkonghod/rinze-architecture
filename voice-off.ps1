# Stop the Irodori TTS server (voice OFF) and give the VRAM back.
# ASCII only (PS 5.1 reads .ps1 as ANSI).

$killed = 0
Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*irodori_openai_tts*' } |
    ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
        $killed++
    }

if ($killed -gt 0) {
    Write-Output ("stopped {0} TTS process(es), VRAM released" -f $killed)
} else {
    Write-Output 'no TTS process was running'
}
