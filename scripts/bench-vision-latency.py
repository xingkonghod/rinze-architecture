"""量一次「看屏幕」的耗时和显存。用于对比 Ollama 各旋钮的效果。

用法：
  python bench-vision-latency.py            量当前配置
然后再改环境变量重启 Ollama，重跑对比。
"""
import base64
import io
import json
import os
import time
import urllib.request

from PIL import Image

OLLAMA = 'http://127.0.0.1:11434'
MODEL = 'qwen3-vl:4b-instruct-q4_K_M'


def shot(width):
    """造一张 16:9 的「屏幕」，内容有文字块，接近真实截图的信息量。"""
    h = int(width * 9 / 16)
    im = Image.new('RGB', (width, h), (246, 246, 248))
    from PIL import ImageDraw
    d = ImageDraw.Draw(im)
    # 几条「工具栏」和「文字行」，让视觉编码有事可做
    for i in range(12):
        y = 40 + i * 30
        d.rectangle([30, y, width - 30, y + 14], fill=(210 + i * 2, 215, 225))
    for i in range(20):
        y = 60 + i * 46
        d.rectangle([60, y, 60 + 180, y + 18], fill=(120, 140, 170))
        d.rectangle([260, y, 260 + 420, y + 18], fill=(190, 195, 205))
    buf = io.BytesIO()
    im.save(buf, format='PNG')
    return base64.b64encode(buf.getvalue()).decode(), im.size


def ask(width):
    b64, size = shot(width)
    body = {
        'model': MODEL,
        'messages': [{'role': 'user', 'content': '这张屏幕上大概有几行文字？只回答数字。', 'images': [b64]}],
        'stream': False,
        'options': {'temperature': 0, 'num_ctx': 6144, 'num_gpu': 24, 'num_predict': 32},
    }
    req = urllib.request.Request(
        OLLAMA + '/api/chat',
        data=json.dumps(body).encode(),
        headers={'Content-Type': 'application/json'},
    )
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=600) as r:
        o = json.loads(r.read())
    dt = time.time() - t0
    prompt_tok = o.get('prompt_eval_count', 0)
    cached = o.get('prompt_eval_cached_count', 0)
    gen = o.get('eval_count', 0)
    return {
        'size': size,
        'sec': dt,
        'prompt_tok': prompt_tok,
        'cached': cached,
        'gen': gen,
        'answer': o.get('message', {}).get('content', '').strip()[:40],
    }


def main():
    print(f'  模型 {MODEL}')
    for w in (1280, 1920):
        r = ask(w)
        print(f'  {r["size"][0]}x{r["size"][1]}  {r["sec"]:.1f}s  '
              f'图像token≈{r["prompt_tok"]}（缓存 {r["cached"]}）  生成 {r["gen"]}  答「{r["answer"]}」')
    try:
        with urllib.request.urlopen(OLLAMA + '/api/ps', timeout=30) as f:
            ps = json.loads(f.read())
        for m in ps.get('models', []):
            print(f'  显存 {m["size_vram"] / 1024**3:.2f} GB  ctx={m.get("context_length")}')
    except Exception as e:
        print('  读不到 /api/ps:', e)


if __name__ == '__main__':
    main()
