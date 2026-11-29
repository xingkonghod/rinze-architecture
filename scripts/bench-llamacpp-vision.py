"""llama.cpp 版看屏幕延迟测试。

目的只有一个：确认视觉编码器能不能真的跑在 GPU 上。
Ollama 的日志写着 `CLIP using CPU backend`，占掉 9.2 秒。
llama.cpp 原生支持把 mmproj 一起 offload 到 GPU。

用法：
  1. 先起服务（见 start-llama-server.ps1）
  2. python bench-llamacpp-vision.py
"""
import base64
import io
import json
import time
import urllib.request

from PIL import Image, ImageDraw

ENDPOINT = 'http://127.0.0.1:11600'


def make_screen(w=1280, h=720, salt=0):
    """造一张有文字的「屏幕」，跟真实截图的信息量接近。"""
    im = Image.new('RGB', (w, h), (246, 246, 248))
    d = ImageDraw.Draw(im)
    for i in range(12):
        y = 40 + i * 30
        d.rectangle([30, y, w - 30, y + 14], fill=(210 + i * 2, 215, 225))
    for i in range(20):
        y = 60 + i * 46
        d.rectangle([60, y, 240, y + 18], fill=(120, 140, 170))
        d.rectangle([260, y, 680, y + 18], fill=(190, 195, 205))
    if salt:
        # 必须让每次请求的像素不同，否则会命中上下文复用，测不出真实开销
        d.point((salt % w, (salt // w) % h), fill=(salt % 255, 0, 0))
    buf = io.BytesIO()
    im.save(buf, format='PNG')
    return base64.b64encode(buf.getvalue()).decode()


def ask(images, prompt, want_timings=True):
    content = prompt
    if images:
        content = [{'type': 'text', 'text': prompt}]
        for b64 in images:
            content.append({'type': 'image_url',
                            'image_url': {'url': 'data:image/png;base64,' + b64}})
    body = {
        'messages': [{'role': 'user', 'content': content}],
        'max_tokens': 24,
        'temperature': 0,
        'stream': False,
    }
    req = urllib.request.Request(
        ENDPOINT + '/v1/chat/completions',
        data=json.dumps(body).encode(),
        headers={'Content-Type': 'application/json'},
    )
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=600) as r:
        o = json.loads(r.read())
    wall = time.time() - t0
    timings = o.get('timings') or {}
    return {
        'wall': wall,
        'prompt_n': timings.get('prompt_n') or (o.get('usage') or {}).get('prompt_tokens'),
        'prompt_ms': timings.get('prompt_ms'),
        'predicted_n': timings.get('predicted_n') or (o.get('usage') or {}).get('completion_tokens'),
        'predicted_ms': timings.get('predicted_ms'),
        'text': (o.get('choices') or [{}])[0].get('message', {}).get('content', '')[:40],
    }


def fmt(r):
    pm = r['prompt_ms']
    pp = f"{pm / 1000:.2f}s" if pm else '?'
    rate = f"{r['prompt_n'] / (pm / 1000):.0f} tok/s" if pm and r['prompt_n'] else ''
    return f"预填充 {pp} ({rate})  token={r['prompt_n']}  总 {r['wall']:.1f}s  答「{r['text'].strip()}」"


def main():
    # 服务起没起
    for path in ('/health', '/props'):
        try:
            with urllib.request.urlopen(ENDPOINT + path, timeout=20) as r:
                print(f'  {path} -> {r.status}')
                break
        except Exception as e:
            print(f'  {path} 失败: {type(e).__name__}')
    else:
        print('  服务没起来，先跑 start-llama-server.ps1')
        return

    print('\n  === 纯文本（对照）===')
    r = ask(None, '这是一段测预填充速度的文字。' * 120 + ' 几行？')
    print('  ' + fmt(r))

    print('\n  === 带图 1280x720 ===')
    for k in range(3):
        r = ask([make_screen(salt=1 + k * 7919)], '这张屏幕上有几行文字？只回答数字。')
        print('  ' + fmt(r))

    print('\n  === 带图 1920x1080 ===')
    r = ask([make_screen(1920, 1080, salt=99991)], '几行文字？只回答数字。')
    print('  ' + fmt(r))

    print('\n  对照：Ollama 纯文本 0.53s / 带图 1280 9.75s（视觉在 CPU）')


if __name__ == '__main__':
    main()
