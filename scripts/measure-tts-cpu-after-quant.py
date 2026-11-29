"""mmproj 量化之后，重测 TTS GPU 声码器的峰值显存。

背景：mmproj 从 F16 量化到 Q8_0，模型常驻从 4507 降到约 3744-4055 MiB。
省下的 ~760 MiB 可能刚好让 TTS 回到 GPU 声码器（2.9 秒/句，而不是 6.1 秒）。

之前 GPU 声码器峰值 7722 MiB（余量 429），太危险。
"""
import os
import socket
import subprocess
import time
import urllib.request

TTS_PY = os.path.join(os.environ['USERPROFILE'], 'Irodori-TTS-Server', '.venv', 'Scripts', 'python.exe')
TTS_DIR = os.path.join(os.environ['USERPROFILE'], 'Irodori-TTS-Server')
BODY = ('{"model":"irodori-tts","input":"今天的便当，是您亲手做的吗",'
        '"voice":"rinze","response_format":"wav"}')


def vram():
    o = subprocess.run(['nvidia-smi', '--query-gpu=memory.used', '--format=csv,noheader,nounits'],
                       capture_output=True, text=True)
    try:
        return int(o.stdout.strip().split('\n')[0])
    except Exception:
        return -1


def up(p=8088):
    s = socket.socket()
    s.settimeout(0.6)
    try:
        s.connect(('127.0.0.1', p))
        return True
    except Exception:
        return False
    finally:
        s.close()


def kill_tts():
    o = subprocess.run(['powershell', '-NoProfile', '-Command',
                        "(Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | "
                        "Where-Object { $_.CommandLine -like '*irodori_openai_tts*' }).ProcessId"],
                       capture_output=True, text=True)
    for x in o.stdout.split():
        if x.strip().isdigit():
            subprocess.run(['taskkill', '/F', '/PID', x.strip()], capture_output=True)


def main():
    kill_tts()
    time.sleep(2)
    base = vram()
    print(f'  起之前（模型常驻）: {base} MiB')

    env = dict(os.environ)
    env['PYTORCH_CUDA_ALLOC_CONF'] = 'expandable_segments:True,max_split_size_mb:128'
    env['IRODORI_CODEC_DEVICE'] = 'cpu'
    env['IRODORI_CODEC_PRECISION'] = 'fp32'

    log = open(os.path.join(os.environ['TEMP'], 'tts-cpu2.log'), 'w', encoding='utf-8', errors='ignore')
    subprocess.Popen([TTS_PY, '-m', 'irodori_openai_tts'], cwd=TTS_DIR, env=env,
                     stdout=log, stderr=subprocess.STDOUT)

    peak = base
    t0 = time.time()
    while time.time() - t0 < 180:
        time.sleep(1)
        peak = max(peak, vram())
        if up():
            print(f'  服务起来 {time.time()-t0:.0f}s，显存 {vram()} MiB')
            break

    # 首句（含模型加载）
    for label in ('首句', '热句'):
        st = time.time()
        try:
            req = urllib.request.Request('http://127.0.0.1:8088/v1/audio/speech',
                                         data=BODY.encode(),
                                         headers={'Content-Type': 'application/json'})
            with urllib.request.urlopen(req, timeout=900) as r:
                audio = r.read()
            cur = vram()
            peak = max(peak, cur)
            print(f'  {label}: {time.time()-st:.1f}s  {len(audio)//1024} KB  显存 {cur}')
        except Exception as e:
            print(f'  {label} 失败: {str(e)[:70]}')
            break

    print(f'\n  峰值 {peak} MiB  余量 {8151 - peak} MiB')
    kill_tts()
    time.sleep(3)
    print(f'  TTS 停后: {vram()} MiB')


if __name__ == '__main__':
    main()
