"""ScreenSpot-Pro 评测（llama.cpp 版 + 修好的提示词）。

为什么重写而不是改原脚本：
  原脚本指向 Ollama 的 /api/chat（11434，已经删了），
  而且提示词里带字面角点数字「左上角是 (0,0)，右下角是 (1000,1000)」——
  2026-10-28 实测发现这会让 4B 直接抄这两个数：
  问「第一条深灰色横条」三次都答 500,980，一模一样、σ=1，而真实位置在 y≈70。
  去掉字面数字之后变成 50,50 / 50,98 / 50,997，接近真实位置。

  所以之前那个 40.5% 是在**坏提示词**下测的，可能被低估了。

用法：
  python eval_screenspot_cpp.py --out results/cpp-1280.json --width 1280
"""
import argparse
import base64
import io
import json
import math
import os
import re
import time
import urllib.request

from PIL import Image

LLAMACPP = 'http://127.0.0.1:11600'
SAMPLES_DIR = os.path.join(os.environ['USERPROFILE'], 'SCSP', 'screenspot')

# 修好的提示词：不出现任何字面坐标数字
PROMPT = (
    '在截图里找出「{text}」，返回它中心的坐标。只输出 JSON：{{"x":数字,"y":数字}}。'
    '坐标是归一化到千分比的整数：画面左上角对应最小值，右下角对应最大值。'
    '找不到就只输出 {{}}。'
)


def load_samples(limit_app=6):
    ann_dir = os.path.join(SAMPLES_DIR, 'annotations')
    img_dir = os.path.join(SAMPLES_DIR, 'images')
    rows = []
    per_app = {}
    for name in sorted(os.listdir(ann_dir)):
        if not name.endswith('.json'):
            continue
        data = json.load(open(os.path.join(ann_dir, name), encoding='utf-8'))
        items = data if isinstance(data, list) else data.get('data', [])
        for it in items:
            app = it.get('application') or name
            if per_app.get(app, 0) >= limit_app:
                continue
            img = it.get('img_filename') or ''
            cand = os.path.join(img_dir, img)
            if not img or not os.path.exists(cand):
                continue
            per_app[app] = per_app.get(app, 0) + 1
            rows.append({
                'id': it.get('id'),
                'app': app,
                'image': cand,
                # 优先中文指令：她平时听的是中文
                'text': it.get('instruction') if os.environ.get('RINZE_EVAL_EN') else (it.get('instruction_cn') or it.get('instruction') or ''),
                'bbox': it.get('bbox'),
                'img_size': it.get('img_size'),
                'ui_type': it.get('ui_type'),
            })
    return rows


def prep(path, width):
    im = Image.open(path).convert('RGB')
    orig = im.size
    if width and im.width != width:
        h = round(im.height * width / im.width)
        im = im.resize((width, h), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, format='PNG')
    return base64.b64encode(buf.getvalue()).decode(), orig, im.size


def ask(b64, text, timeout=300):
    body = {
        'messages': [{
            'role': 'user',
            'content': [
                {'type': 'text', 'text': PROMPT.format(text=text)},
                {'type': 'image_url', 'image_url': {'url': 'data:image/png;base64,' + b64}},
            ],
        }],
        'max_tokens': 60,
        'temperature': 0,
        'stream': False,
    }
    req = urllib.request.Request(LLAMACPP + '/v1/chat/completions',
                                 data=json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json'})
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=timeout) as r:
        o = json.loads(r.read())
    dt = time.time() - t0
    ch = (o.get('choices') or [{}])[0]
    return (ch.get('message') or {}).get('content', ''), o.get('timings') or {}, dt


def parse_coord(txt):
    m = re.search(r'\{\s*"x"\s*:\s*([\d.]+)\s*,\s*"y"\s*:\s*([\d.]+)\s*\}', txt)
    if not m:
        return None
    try:
        return float(m[1]), float(m[2])
    except ValueError:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--width', type=int, default=1280, help='0 表示用原图')
    ap.add_argument('--out', required=True)
    ap.add_argument('--limit-app', type=int, default=6)
    ap.add_argument('--limit', type=int, default=0, help='只跑前 N 条（0=全部）')
    args = ap.parse_args()

    samples = load_samples(args.limit_app)
    if args.limit:
        samples = samples[:args.limit]
    print(f'  样本 {len(samples)} 条，宽度 {args.width or "原图"}')

    results = []
    hit = 0
    times = []
    for i, s in enumerate(samples, 1):
        try:
            b64, orig, size = prep(s['image'], args.width)
            txt, tm, dt = ask(b64, s['text'])
            c = parse_coord(txt)
            ok = False
            px = py = None
            if c and s['bbox']:
                # 归一化坐标 -> 像素
                px = c[0] / 1000 * size[0]
                py = c[1] / 1000 * size[1]
                x1, y1, x2, y2 = s['bbox']
                # bbox 是**原图**坐标（3840 那种），必须按缩放比例换算。
                # 原来写的是「超出缩放后尺寸才换算」——3840x1080 缩到 1280x360 后，
                # 一个 [91,278,172,310] 的框两个维度都没超出，就没换算，
                # 于是判在全错的位置。必须无条件换算。
                sx, sy = size[0] / orig[0], size[1] / orig[1]
                x1, y1, x2, y2 = x1 * sx, y1 * sy, x2 * sx, y2 * sy
                ok = x1 <= px <= x2 and y1 <= py <= y2
            if ok:
                hit += 1
            times.append(dt)
            results.append({
                'app': s['app'], 'text': s['text'], 'ok': ok,
                'raw': txt[:120], 'coord': c, 'pixel': [px, py],
                'bbox': s['bbox'], 'sec': round(dt, 2),
                'prompt_n': tm.get('prompt_n'), 'prompt_ms': tm.get('prompt_ms'),
            })
            mark = '✓' if ok else '✗'
            print(f'  [{i}/{len(samples)}] {mark} {s["app"][:14]:<14} {dt:5.1f}s  {s["text"][:26]}')
        except Exception as e:
            results.append({'app': s['app'], 'text': s['text'], 'ok': False,
                            'error': str(e)[:120]})
            print(f'  [{i}/{len(samples)}] ! {s["app"][:14]:<14} 失败 {str(e)[:50]}')

    acc = hit / max(len(samples), 1)
    payload = {
        'at': time.strftime('%Y-%m-%dT%H:%M:%S'),
        'backend': 'llamacpp',
        'endpoint': LLAMACPP,
        'width': args.width,
        'prompt': PROMPT,
        'metrics': {'overall': {'acc': round(acc, 4), 'hit': hit, 'total': len(samples)}},
        'avg_sec': round(sum(times) / max(len(times), 1), 2) if times else None,
        'details': results,
    }
    os.makedirs(os.path.dirname(args.out) or '.', exist_ok=True)
    json.dump(payload, open(args.out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(f'\n  === {hit}/{len(samples)} = {acc*100:.1f}% ===')
    if times:
        print(f'  平均 {sum(times)/len(times):.1f} 秒/条')


if __name__ == '__main__':
    main()
