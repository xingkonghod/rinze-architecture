"""量 TTS 全本地（GPU 声码器）+ 模型 一共占多少显存。

背景（2026-10-28 实测过）：
  TTS 声码器在 GPU（bf16）  合成 2.89 秒/句
  TTS 声码器在 CPU（fp32）  合成 6.1 秒/句，省 3.68 GB

现在 llama.cpp 已经占了 4507 MiB，卡总 8151。剩 3644 MiB。
之前量到 TTS 自己要吃 ~4.4 GB —— 那这一起跑会超。

这个脚本边起边盯着显存，超过 7800 MiB 立刻杀掉（之前在 7800 附近蓝屏过两次）。
"""
import os
import subprocess
import sys
import time
import urllib.request

TTS_PY = os.path.join(os.environ['USERPROFILE'], 'Irodori-TTS-Server', '.venv', 'Scripts', 'python.exe')
TTS_DIR = os.path.join(os.environ['USERPROFILE'], 'Irodori-TTS-Server')
SAFE_MB = 7800

BODY = ('{"model":"irodori-tts","input":"今天天气不错，您要出门吗",'
        '"voice":"rinze","response_format":"wav"}')


def vram():
    out = subprocess.run(
        ['nvidia-smi', '--query-gpu=memory.used', '--format=csv,noheader,nounits'],
        capture_output=True, text=True)
    try:
        return int(out.stdout.strip().split('\n')[0])
    except Exception:
        return -1


def port_up(p=8088):
    import socket
    s = socket.socket()
    s.settimeout(0.6)
    try:
        s.connect(('127.0.0.1', p))
        return True
    except Exception:
        return False
    finally:
        s.close()


def tts_procs():
    out = subprocess.run(
        ['powershell', '-NoProfile', '-Command',
         "(Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | "
         "Where-Object { $_.CommandLine -like '*irodori_openai_tts*' }).ProcessId"],
        capture_output=True, text=True)
    return [int(x) for x in out.stdout.split() if x.strip().isdigit()]


def kill_tts():
    for pid in tts_procs():
        subprocess.run(['taskkill', '/F', '/PID', str(pid)], capture_output=True)


def try_mode(label, cpu_codec):
    base = vram()
    print(f'\n  === {label} ===')
    print(f'  起之前显存: {base} MiB')

    env = dict(os.environ)
    env['PYTORCH_CUDA_ALLOC_CONF'] = 'expandable_segments:True,max_split_size_mb:128'
    env['IRODORI_CODEC_DEVICE'] = 'cpu' if cpu_codec else 'cuda'
    env['IRODORI_CODEC_PRECISION'] = 'fp32' if cpu_codec else 'bf16'

    log = open(os.path.join(os.environ['TEMP'], 'tts-probe.log'), 'w', encoding='utf-8', errors='ignore')
    p = subprocess.Popen([TTS_PY, '-m', 'irodori_openai_tts'], cwd=TTS_DIR,
                         env=env, stdout=log, stderr=subprocess.STDOUT)

    peak = base
    loaded = False
    t0 = time.time()
    while time.time() - t0 < 240:
        time.sleep(1)
        cur = vram()
        peak = max(peak, cur)
        if cur > SAFE_MB:
            print(f'  !! 显存 {cur} MiB 超过安全线 {SAFE_MB}，立刻杀')
            kill_tts()
            return None
        if port_up() and not loaded:
            loaded = True
            print(f'  服务起来（{time.time()-t0:.0f}s），显存 {cur} MiB')
        # 起服务后给模型加载的时间
        if loaded and time.time() - t0 > 30:
            break

    if not loaded:
        print(f'  服务没起来（{time.time()-t0:.0f}s），显存峰值 {peak}')
        kill_tts()
        return None

    # 合成一句，看峰值
    try:
        req = urllib.request.Request('http://127.0.0.1:8088/v1/audio/speech',
                                     data=BODY.encode(),
                                     headers={'Content-Type': 'application/json'})
        for i in range(3):
            st = time.time()
            with urllib.request.urlopen(req, timeout=600) as r:
                audio = r.read()
            cur = vram()
            peak = max(peak, cur)
            print(f'  第{i+1}句: {time.time()-st:.1f}s  {len(audio)//1024} KB  显存 {cur}')
            if cur > SAFE_MB:
                print('  !! 超线，杀')
                kill_tts()
                return None
            break
    except Exception as e:
        print('  合成失败:', str(e)[:80])

    print(f'  → 峰值 {peak} MiB（比之前多 {peak - base} MiB）')
    kill_tts()
    time.sleep(3)
    return peak


def main():
    print(f'  卡总显存: 8151 MiB   当前: {vram()} MiB   安全线: {SAFE_MB} MiB')
    kill_tts()
    time.sleep(2)

    a = try_mode('全本地（声码器 GPU bf16）', cpu_codec=False)
    time.sleep(3)
    b = try_mode('混合（声码器 CPU fp32）', cpu_codec=True)

    print('\n  === 结果 ===')
    base = vram()
    print(f'  只跑模型:                4507 MiB（前面量的）')
    if a:
        print(f'  模型 + TTS 全本地:       {a} MiB')
    else:
        print(f'  模型 + TTS 全本地:       装不下（中途被杀或失败）')
    if b:
        print(f'  模型 + TTS 声码器在 CPU: {b} MiB')
    else:
        print(f'  模型 + TTS 声码器在 CPU: 失败')
    print(f'  现在（TTS 已停）:        {base} MiB')


if __name__ == '__main__':
    main()
