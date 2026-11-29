"""量预填充时的真实显存峰值（不是空闲值）。

社区文档指出：nvidia-smi 看到的是空闲显存，预填充的峰值看不到。
我们之前报的 4.58 GB 就是空闲值——真正的风险在这里。

做法：一边发请求，一边每 100ms 采一次 nvidia-smi，取最大值。
"""
import base64
import io
import json
import subprocess
import threading
import time
import urllib.request

from PIL import Image, ImageDraw

ENDPOINT = 'http://127.0.0.1:11600'


def screen(w=1280, h=720):
    im = Image.new('RGB', (w, h), (246, 246, 248))
    d = ImageDraw.Draw(im)
    for i in range(12):
        y = 40 + i * 30
        d.rectangle([30, y, w - 30, y + 14], fill=(210 + i * 2, 215, 225))
    for i in range(20):
        y = 60 + i * 46
        d.rectangle([60, y, 240, y + 18], fill=(120, 140, 170))
        d.rectangle([260, y, 680, y + 18], fill=(190, 195, 205))
    buf = io.BytesIO()
    im.save(buf, format='PNG')
    return base64.b64encode(buf.getvalue()).decode()


def vram_mb():
    out = subprocess.run(
        ['nvidia-smi', '--query-gpu=memory.used', '--format=csv,noheader,nounits'],
        capture_output=True, text=True)
    try:
        return int(out.stdout.strip().split('\n')[0])
    except Exception:
        return 0


def sample(stop, peak):
    while not stop.is_set():
        peak[0] = max(peak[0], vram_mb())
        time.sleep(0.1)


def ask(b64, prompt='这张屏幕上有几行文字？只回答数字。'):
    body = {
        'messages': [{'role': 'user', 'content': [
            {'type': 'text', 'text': prompt},
            {'type': 'image_url', 'image_url': {'url': 'data:image/png;base64,' + b64}},
        ]}],
        'max_tokens': 16, 'temperature': 0, 'stream': False, 'cache_prompt': False,
    }
    req = urllib.request.Request(ENDPOINT + '/v1/chat/completions',
                                 data=json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json'})
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=600) as r:
        o = json.loads(r.read())
    return time.time() - t0, (o.get('timings') or {}), (o.get('choices') or [{}])[0].get('message', {}).get('content', '')


def main():
    idle = vram_mb()
    print(f'  空闲显存: {idle} MiB')
    b64 = screen()
    # 预热一次（首次有图算图的开销）
    ask(b64, '几行？')
    time.sleep(0.5)

    stop = threading.Event()
    peak = [0]
    t = threading.Thread(target=sample, args=(stop, peak), daemon=True)
    t.start()
    runs = []
    for i in range(3):
        dt, tm, ans = ask(b64 + '' if i == 0 else screen(1280, 720) if False else b64)
        runs.append((dt, tm.get('prompt_ms'), tm.get('prompt_n'), ans.strip()))
        time.sleep(0.2)
    stop.set()
    t.join(timeout=2)

    print(f'  预填充峰值显存: {peak[0]} MiB  （比空闲多 {peak[0] - idle} MiB）')
    for dt, pms, pn, ans in runs:
        print(f'    总 {dt:.2f}s  预填充 {pms/1000:.2f}s  token {pn}  答「{ans[:8]}」')


if __name__ == '__main__':
    main()
