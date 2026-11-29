"""让本地小模型直接写 SVG，看它到底能画成什么样。

和 pixel2svg.py 的区别：
  pixel2svg.py 是我按手册写的确定性管线——像素级重合，但算法是写死的。
  这个脚本是「让模型画」：给它图 + 调色板 + 约束，它自己吐 SVG 代码。

值得做的原因：手册本来就是给 agent 用的（"直接扔给agent"）。
如果 4B 能画出可用的东西，那这套东西就不用我写死算法；
如果画不出来，也能量化地说明「差多少」，而不是凭感觉。

用法：
    python scripts/model-draw-svg.py --size 96 --max-shapes 80
"""
import argparse
import base64
import io
import json
import os
import re
import subprocess
import sys
import time

import numpy as np
import urllib.request
from PIL import Image

OLLAMA = 'http://127.0.0.1:11434'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'out')


def prepare(image_path, size, crop=None):
    im = Image.open(image_path).convert('RGB')
    if crop:
        im = im.crop(crop)
    im = im.resize((size, size), Image.LANCZOS)
    return im


def palette_of(im, k=16):
    """给模型一个调色板，省得它自己编颜色（编出来的多半对不上）。"""
    q = im.quantize(colors=k, method=Image.MEDIANCUT)
    pal = q.getpalette()[:k * 3]
    colors = [tuple(pal[i * 3:i * 3 + 3]) for i in range(k)]
    return colors


def build_prompt(colors, size, max_shapes):
    lines = [f'  #{r:02X}{g:02X}{b:02X}' for (r, g, b) in colors]
    return (
        f'用纯 SVG 画出这张 {size}×{size} 的图。\n\n'
        f'只能用下面这些颜色（每行一个）：\n' + '\n'.join(lines) + '\n\n'
        '规则：\n'
        f'- viewBox="0 0 {size} {size}"，width="{size}" height="{size}"\n'
        f'- 最多 {max_shapes} 个形状；只用 <rect> 和 <path>，不要 <image>、不要渐变、不要 CSS\n'
        '- 大色块先画（背景），细节后画（覆盖在上面）\n'
        '- 直接输出 <svg ...>...</svg>，不要解释，不要 markdown 代码块\n'
    )


def ask(model, prompt, images, timeout=600):
    body = {
        'model': model,
        'messages': [{'role': 'user', 'content': prompt, 'images': images}],
        'stream': False,
        'options': {'num_ctx': 8192, 'num_gpu': 24, 'temperature': 0.4, 'num_predict': 4000},
    }
    req = urllib.request.Request(OLLAMA + '/api/chat', data=json.dumps(body).encode(),
                                 headers={'Content-Type': 'application/json'})
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=timeout) as r:
        o = json.loads(r.read())
    return o.get('message', {}).get('content', ''), time.time() - t0


def extract_svg(text):
    m = re.search(r'<svg[\s\S]*?</svg>', text, re.I)
    if m:
        return m.group(0)
    # 模型经常写到一半就被 num_predict 截断，没有 </svg>。
    # 直接把尾巴切掉再补上闭合标签，能救回大部分内容——
    # 不救的话整份输出白扔（实测 4B 写了 7812 字符全是有效形状）。
    m = re.search(r'<svg[\s\S]*', text, re.I)
    if not m:
        return None
    s = m.group(0)
    cut = s.rfind('>')
    if cut < 0:
        return None
    s = s[:cut + 1]
    if not re.search(r'</svg>\s*$', s, re.I):
        s += '</svg>'
    return s


def render_and_compare(svg, ref_im, size, tag):
    """用 Chrome 截图，再和参考图逐像素比。"""
    os.makedirs(OUT, exist_ok=True)
    html = os.path.join(OUT, f'draw-{tag}.html')
    with io.open(html, 'w', encoding='utf-8') as f:
        f.write('<!doctype html><meta charset="utf-8">'
                '<style>html,body{margin:0;padding:0;background:#fff}svg{display:block}</style>'
                + svg)
    shot = os.path.join(OUT, f'draw-{tag}.png')
    if os.path.exists(shot):
        os.remove(shot)
    chrome = r'C:\Program Files\Google\Chrome\Application\chrome.exe'
    subprocess.run([chrome, '--headless', '--disable-gpu', '--hide-scrollbars',
                    '--force-device-scale-factor=1', f'--window-size={size},{size + 120}',
                    f'--screenshot={shot}', f'file:///{html.replace(chr(92), "/")}?v={int(time.time())}'],
                   capture_output=True, timeout=180)
    time.sleep(1.5)
    if not os.path.exists(shot):
        return None, html, shot
    a = np.asarray(Image.open(shot).convert('RGB'), dtype=np.int16)[:size, :size]
    b = np.asarray(ref_im, dtype=np.int16)
    d = np.abs(a - b).max(axis=2)
    return {'mean': float(d.mean()), 'le5': float((d <= 5).mean()),
            'le20': float((d <= 20).mean()), 'le40': float((d <= 40).mean())}, html, shot


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--size', type=int, default=96)
    ap.add_argument('--max-shapes', type=int, default=80)
    ap.add_argument('--k', type=int, default=16)
    ap.add_argument('--model', default='qwen3-vl:4b-instruct-q4_K_M')
    ap.add_argument('--full', action='store_true', help='用整张图而不是脸部裁切')
    args = ap.parse_args()

    src = os.path.join(os.environ['USERPROFILE'], 'Pictures', 'rinze', '02_杜野凛世_染光満月_5K.jpg')
    im = Image.open(src)
    # 裁脸部：整图缩小到 96 基本看不清是谁，裁脸更有意义
    crop = None if args.full else (int(im.width * 0.40), int(im.height * 0.06),
                                   int(im.width * 0.62), int(im.height * 0.34))
    ref = prepare(src, args.size, crop)
    colors = palette_of(ref, args.k)

    buf = io.BytesIO()
    ref.save(buf, format='PNG')
    b64 = base64.b64encode(buf.getvalue()).decode()

    prompt = build_prompt(colors, args.size, args.max_shapes)
    print(f'  模型 {args.model}  尺寸 {args.size}×{args.size}  调色板 {args.k} 色  上限 {args.max_shapes} 形状')
    print(f'  调色板：' + ' '.join('#%02X%02X%02X' % c for c in colors[:8]) + ' ...')

    txt, sec = ask(args.model, prompt, [b64])
    print(f'  模型耗时 {sec:.1f} 秒，输出 {len(txt)} 字符')

    svg = extract_svg(txt)
    if not svg:
        print('  ✗ 它没输出 <svg>')
        print('  前 300 字符：' + txt[:300].replace('\n', ' '))
        return 1

    n_shapes = len(re.findall(r'<(rect|path|polygon|circle)', svg, re.I))
    print(f'  合法 SVG，{n_shapes} 个形状，{len(svg) / 1024:.1f} KB')

    m, html, shot = render_and_compare(svg, ref, args.size, 'model')
    if not m:
        print('  ✗ 截图失败')
        return 1
    print(f'\n  === 逐像素（{args.size}×{args.size}）===')
    print(f'    平均误差 {m["mean"]:.1f}/255')
    print(f'    ≤5 {m["le5"]*100:.1f}%   ≤20 {m["le20"]*100:.1f}%   ≤40 {m["le40"]*100:.1f}%')
    print(f'  参考图 out/draw-ref.png   模型输出 out/draw-model.png')

    ref.save(os.path.join(OUT, 'draw-ref.png'))
    # 并排
    if os.path.exists(shot):
        got = Image.open(shot).convert('RGB').crop((0, 0, args.size, args.size))
        gap = 8
        canvas = Image.new('RGB', (args.size * 2 + gap, args.size), (20, 20, 20))
        canvas.paste(ref, (0, 0))
        canvas.paste(got, (args.size + gap, 0))
        big = canvas.resize((canvas.width * 4, canvas.height * 4), Image.NEAREST)
        big.save(os.path.join(OUT, 'draw-compare.png'))
        print('  并排放大 4 倍 out/draw-compare.png')
    return 0


if __name__ == '__main__':
    sys.exit(main())
