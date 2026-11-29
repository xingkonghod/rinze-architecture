"""ScreenSpot-Pro 本地评测：用我们自己的模型和提示词，算 Element Accuracy。

口径完全按官方：
  · 数据用 likaixin/ScreenSpot-Pro 的 annotations（img_filename / bbox / instruction / img_size）
  · 指标 Element Accuracy —— 预测点落在 bbox 矩形内即算对
  · 输出 JSON 用官方结构：metrics.overall.{text_acc,icon_acc,action_acc} + details

和官方不同的两处（都要记录，因为这才是我们真实的部署条件）：
  1. 图片可能被缩放到指定宽度（我们的管线是 1280）——官方用原图
  2. 记录坐标 token 的困惑度（AutoFocus 用它判断不确定性）

用法：
  python eval_screenspot.py --width 1280 --out results/ss_pro_1280.json
  python eval_screenspot.py --width 0    --out results/ss_pro_native.json   # 原图
"""
import argparse
import base64
import io
import json
import math
import os
import time
import urllib.request

from PIL import Image

BASE = os.path.join(os.environ['USERPROFILE'], 'SCSP', 'screenspot')
OLLAMA = 'http://127.0.0.1:11434/api/chat'

# 必须和 brain 用同一套 Ollama 参数，否则两边互相重载模型。
# 踩过这个坑：评测用 4096/28 跑，brain 用 6144/24，GPU 利用率 0% 但谁都不出结果。
_CFG = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'config.json')
_c = json.load(open(_CFG, encoding='utf-8')) if os.path.exists(_CFG) else {}
_l = _c.get('local', {})
MODEL = _l.get('visionModel') or 'qwen3-vl:4b-instruct-q4_K_M'
NUM_CTX = int(_l.get('numCtx') or 6144)
NUM_GPU = int(_l.get('numGpu') or 24)
KEEP_ALIVE = _l.get('keepAlive') or '5m'
print(f'  参数: {MODEL} ctx={NUM_CTX} gpu={NUM_GPU} keep={KEEP_ALIVE}', flush=True)

# 和 tools/computer.js 里 click_text 用的提示词保持一致
PROMPT = (
    '在截图里找出「{text}」，返回它中心的坐标。只输出 JSON：{{"x":数字,"y":数字}}。'
    '坐标用 0-1000 的归一化值，左上角是 (0,0)，右下角是 (1000,1000)。找不到就只输出 {{}}。'
)


def load_samples(limit_per_app=6):
    ann_dir = os.path.join(BASE, 'annotations')
    out = []
    for fn in sorted(os.listdir(ann_dir)):
        if not fn.endswith('.json'):
            continue
        rows = json.load(open(os.path.join(ann_dir, fn), encoding='utf-8'))
        seen_img = {}
        for r in rows:
            p = os.path.join(BASE, 'images', r['img_filename'])
            if not os.path.exists(p):
                continue
            if r['img_filename'] in seen_img:
                # 同一张图的多条指令都收，不重复下载但有不同 target
                out.append(dict(r, path=p))
            elif len(seen_img) < limit_per_app:
                seen_img[r['img_filename']] = True
                out.append(dict(r, path=p))
    return out


def encode(path, width):
    img = Image.open(path).convert('RGB')
    orig = img.size
    if width and img.width > width:
        h = round(img.height * width / img.width)
        img = img.resize((width, h), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format='JPEG', quality=85)
    return base64.b64encode(buf.getvalue()).decode(), orig, img.size


def ask(b64, text, want_logprobs=True, timeout=300):
    body = {
        'model': MODEL,
        'messages': [{'role': 'user', 'content': PROMPT.format(text=text), 'images': [b64]}],
        'stream': False,
        'options': {'num_ctx': NUM_CTX, 'num_gpu': NUM_GPU, 'num_predict': 60,
                    'temperature': 0, 'keep_alive': KEEP_ALIVE},
    }
    if want_logprobs:
        body['logprobs'] = True
        body['top_logprobs'] = 1
    req = urllib.request.Request(OLLAMA, data=json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json'})
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=timeout) as r:
        o = json.loads(r.read())
    dt = time.time() - t0
    return o.get('message', {}).get('content', ''), o.get('logprobs'), dt


def parse_coord(txt):
    import re
    m = re.search(r'\{\s*"x"\s*:\s*([\d.]+)\s*,\s*"y"\s*:\s*([\d.]+)\s*\}', txt)
    if not m:
        return None
    try:
        return float(m[1]), float(m[2])
    except ValueError:
        return None


def coord_ppl(logprobs):
    """坐标 token 的困惑度。AutoFocus 用它衡量空间不确定性。

    只取数字类 token（含 0-9 的），因为它们才是决定坐标的那几个。
    """
    if not logprobs:
        return None
    vals = []
    for item in logprobs:
        tok = str(item.get('token', ''))
        if any(ch.isdigit() for ch in tok):
            lp = item.get('logprob')
            if isinstance(lp, (int, float)) and lp < 0:
                vals.append(lp)
    if not vals:
        return None
    return math.exp(-sum(vals) / len(vals))


def in_bbox(x, y, bbox):
    x1, y1, x2, y2 = bbox
    return x1 <= x <= x2 and y1 <= y <= y2


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--width', type=int, default=1280, help='0 表示用原图')
    ap.add_argument('--out', required=True)
    ap.add_argument('--limit-app', type=int, default=6)
    ap.add_argument('--no-logprobs', action='store_true')
    args = ap.parse_args()

    samples = load_samples(args.limit_app)
    print(f'样本 {len(samples)} 条，宽度 {"原图" if not args.width else args.width}')

    details = []
    for i, s in enumerate(samples, 1):
        b64, orig, scaled = encode(s['path'], args.width)
        txt, lp, dt = ask(b64, s['instruction'], want_logprobs=not args.no_logprobs)
        c = parse_coord(txt)
        # 模型给的是缩略图上的归一化坐标，换算回原图
        ok = False
        px = py = None
        if c:
            # 归一化坐标和缩放无关，直接按比例还原到原图
            px = c[0] / 1000.0 * orig[0]
            py = c[1] / 1000.0 * orig[1]
            ok = in_bbox(px, py, s['bbox'])
        details.append({
            'id': s['id'],
            'application': s.get('application'),
            'instruction': s['instruction'],
            'bbox': s['bbox'],
            'pred': [round(px, 1), round(py, 1)] if px is not None else None,
            'ok': ok,
            'ppl': coord_ppl(lp),
            'sec': round(dt, 1),
            'img_size': list(orig),
            'sent_size': list(scaled),
        })
        if i % 10 == 0 or i == len(samples):
            done = [d for d in details if d['ok']]
            print(f'  {i}/{len(samples)}  当前准确率 {len(done)}/{i} = {len(done)/i*100:.1f}%', flush=True)

    n = len(details)
    okn = sum(1 for d in details if d['ok'])
    avg_sec = sum(d['sec'] for d in details) / max(1, n)
    # 官方按 text/icon/action 分，我们这里只有文本类指令，全部归 text
    result = {
        'config': {'model': MODEL, 'width': args.width, 'prompt': PROMPT, 'n': n},
        'metrics': {
            'overall': {
                'text_acc': okn / max(1, n),
                'icon_acc': 0.0,
                'action_acc': 0.0,
                'element_acc': okn / max(1, n),
            },
            'leaderboard_simple_style': {},
            'avg_sec': avg_sec,
        },
        'details': details,
    }
    # 按应用分组
    by_app = {}
    for d in details:
        by_app.setdefault(d['application'] or '?', []).append(d)
    for app, ds in by_app.items():
        result['metrics']['leaderboard_simple_style'][f'group:{app}'] = {
            'text_acc': sum(1 for d in ds if d['ok']) / len(ds),
            'icon_acc': 0.0,
            'action_acc': 0.0,
            'n': len(ds),
        }

    out = args.out if os.path.isabs(args.out) else os.path.join(BASE, args.out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    json.dump(result, open(out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)

    print(f'\n=== 结果 ===')
    print(f'  Element Accuracy {okn}/{n} = {okn/max(1,n)*100:.1f}%')
    print(f'  平均耗时 {avg_sec:.1f}s/条')
    print('  按应用：')
    for app, ds in sorted(by_app.items()):
        a = sum(1 for d in ds if d['ok'])
        print(f'    {app:<24} {a}/{len(ds)}')
    ppls = [d['ppl'] for d in details if d['ppl']]
    if ppls:
        print(f'  坐标困惑度 中位数 {sorted(ppls)[len(ppls)//2]:.2f}  范围 {min(ppls):.2f}-{max(ppls):.2f}')
    print(f'  写出 {out}')


if __name__ == '__main__':
    main()
