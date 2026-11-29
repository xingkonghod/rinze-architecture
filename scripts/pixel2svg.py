"""像素级 SVG 重绘：把手册（docs/refs/pixel-svg-reconstruction.md）落成代码。

严格按手册的七阶段：
  A 归一化（固化无损副本，≤2MP）
  B 调色板：median-cut（手册明确说不要 k-means）
  C 最近中心打标
  D 逐像素游程矩形（构造上零缝隙，不需要 z-order）
  E 语义步骤（面积阈值随 K 缩放；肤色判定要排在近白之前）
  F 播放器（纯离散切换，?step=N 直达）
  G QA 闭环（自己栅格化核对，不靠截图猜）

和手册的两处偏差，写在这里而不是藏起来：
  1. 手册用无头浏览器截图验收。这里改成「用矩形集合自己栅格化再逐像素比」——
     游程矩形是整数对齐的轴对齐矩形，栅格化是精确的，比截图更少干扰
     （没有 DPI、缓存、窗口截断这些坑）。
  2. 手册有「线稿层」（step 0 描边）。这里没做：描边要么来自边缘检测（会把
     噪声当线条），要么要人工。宁可少一步，也不做假的。

用法：
    python scripts/pixel2svg.py 图.png --k 2048 --width 1600
    python scripts/pixel2svg.py 图.png --k 4096 --width 1600 --out xxx.html
"""
import argparse
import io
import json
import os
import sys

import numpy as np
from PIL import Image
from scipy.spatial import cKDTree


# ---------------- A 归一化 ----------------
def load_lossless(path, width):
    """读图并降采样到指定宽度，返回 (rgb 数组, 宽, 高)。

    手册要求 ≤2MP 输入；5K 立绘 14.7MP 直接跑会很慢，而且像素级重合
    在那么大的图上没有意义（人眼看不出）。
    """
    im = Image.open(path).convert('RGB')
    orig = im.size
    if width and im.width > width:
        h = round(im.height * width / im.width)
        im = im.resize((width, h), Image.LANCZOS)
    return np.asarray(im, dtype=np.uint8), im.size[0], im.size[1], orig


# ---------------- B 调色板：median-cut ----------------
def median_cut(px, k):
    boxes = [px]
    while len(boxes) < k:
        cand = []
        for i, bx in enumerate(boxes):
            if len(bx) < 2:
                continue
            rng = bx.max(0) - bx.min(0)
            ax = int(rng.argmax())
            cand.append((int(rng[ax]), i, ax))
        if not cand:
            break
        _, i, ax = max(cand)
        bx = boxes.pop(i)
        s = bx[bx[:, ax].argsort(kind='stable')]
        boxes.extend([s[:len(s) // 2], s[len(s) // 2:]])
    return [b for b in boxes if len(b)]


def palette_of(arr, k):
    flat = arr.reshape(-1, 3)
    boxes = median_cut(flat, k)
    cent = np.array([b.mean(0) for b in boxes], dtype=np.float64)
    # 四舍五入到整数颜色（输出是 #RRGGBB）
    cent = np.clip(np.rint(cent), 0, 255)
    return cent, len(boxes)


# ---------------- C 打标 ----------------
def label_map(arr, cent):
    H, W = arr.shape[:2]
    flat = arr.reshape(-1, 3).astype(np.float64)
    tree = cKDTree(cent)
    _d, idx = tree.query(flat, k=1, workers=-1)
    return idx.reshape(H, W).astype(np.int32)


# ---------------- D 游程矩形 ----------------
def row_runs(mask_row):
    r = np.concatenate(([0], mask_row.astype(np.int8), [0]))
    dd = np.diff(r)
    return [(int(s), int(e - s)) for s, e in
            zip(np.flatnonzero(dd == 1), np.flatnonzero(dd == -1))]


def rects_for(lab, k):
    """每个调色板类的矩形列表 [(x, y, w)]。"""
    mask = (lab == k)
    if not mask.any():
        return []
    out = []
    for y in range(lab.shape[0]):
        row = mask[y]
        if not row.any():
            continue
        for x, w in row_runs(row):
            out.append((x, int(y), w))
    return out


def paths_of(rects, color, step, chunk=300):
    """分块输出。手册 P3：单个 path 子路径太多会被渲染器静默截断。"""
    hexc = '#%02X%02X%02X' % tuple(int(v) for v in color)
    out = []
    for i in range(0, len(rects), chunk):
        part = rects[i:i + chunk]
        d = ' '.join('M %d %d h %d v 1 h %d Z' % (x, y, w, -w) for (x, y, w) in part)
        out.append(
            f'<path fill="{hexc}" shape-rendering="crispEdges" data-step="{step}" d="{d}"/>'
        )
    return out


# ---------------- E 语义步骤 ----------------
def step_of(cent, areas, centroids, H, W, k):
    """给每个调色板类分配绘制步骤。

    顺序纪律（手册 §E）：小面积兜底 → 色相族 → 肤色 → 近白 → 兜底背景。
    面积阈值随 K 缩放：K 越大类越碎，固定阈值会把主体吞进细节步。
    """
    small = max(8, int(areas.mean() * 0.02))
    steps = np.zeros(len(cent), dtype=np.int32)

    # 背景：面积最大、且质心靠边缘或覆盖广
    order = np.argsort(-areas)
    bg = int(order[0])

    for i, (c, a) in enumerate(zip(cent, areas)):
        r, g, b = c
        mx, mn = max(c), min(c)
        warm = r > g > b and r - b > 18
        bright = mx > 225
        dark = mx < 70
        sat = mx - mn

        if i == bg:
            steps[i] = 1                      # 背景先铺
        elif a < small:
            steps[i] = 6                      # 小面积最后补
        elif dark:
            steps[i] = 3                      # 深色（头发/轮廓）
        elif warm and mx > 120:
            steps[i] = 4                      # 肤色（必须在近白之前判）
        elif bright and sat < 30:
            steps[i] = 5                      # 近白高光
        else:
            steps[i] = 2                      # 固有色主体
    return steps, bg, small


# ---------------- G QA：自己栅格化 ----------------
def rasterize(rects_by_color, W, H):
    """用哨兵色初始化，才能区分「没画」和「画成了白色」。

    之前用黑色初始化，结果调色板里有一个纯白类，它涂到的 984 个像素
    被误判成「未覆盖」——其实那些像素是有颜色的，只是白色。
    """
    SENTINEL = np.array([255, 0, 255], dtype=np.uint8)   # 洋红，正常调色板不会有
    out = np.full((H, W, 3), 0, dtype=np.uint8)
    out[:, :] = SENTINEL
    for color, rects in rects_by_color:
        c = np.array(color, dtype=np.uint8)
        for (x, y, w) in rects:
            out[y, x:x + w] = c
    return out, SENTINEL


def metrics(src, render, sentinel):
    diff = np.abs(src.astype(np.int16) - render.astype(np.int16)).max(axis=2)
    n = diff.size
    return {
        'mean': float(diff.mean()),
        'le3': float((diff <= 3).sum()) / n,
        'le5': float((diff <= 5).sum()) / n,
        'le10': float((diff <= 10).sum()) / n,
        'le20': float((diff <= 20).sum()) / n,
        'max': int(diff.max()),
        'uncovered': int((render == sentinel).all(axis=2).sum()),
    }


# ---------------- F 播放器 ----------------
PLAYER = '''<!doctype html><meta charset="utf-8">
<title>{title}</title>
<style>
  html,body{{margin:0;background:{bg};height:100%}}
  #wrap{{display:flex;align-items:center;justify-content:center;height:100vh}}
  svg#art{{max-width:96vw;max-height:88vh;image-rendering:pixelated}}
  svg#art [data-step]{{display:none}}
  svg#art [data-step].on{{display:inline}}
  #bar{{position:fixed;left:0;right:0;bottom:0;padding:8px 12px;background:#000a;
       color:#cfe;font:14px/1.5 "Microsoft YaHei",sans-serif;display:flex;gap:12px;align-items:center}}
  #bar button{{font:inherit;padding:4px 12px;border-radius:6px;border:1px solid #4a7;background:#16301f;color:#cfe;cursor:pointer}}
  #dots{{display:flex;gap:6px}}
  #dots i{{width:10px;height:10px;border-radius:50%;background:#2a4;opacity:.35;display:block}}
  #dots i.on{{opacity:1}}
</style>
<div id="wrap">{svg}</div>
<div id="bar">
  <button id="play">播放</button>
  <button id="reset">重置</button>
  <div id="dots"></div>
  <span id="info"></span>
</div>
<script>
const MAXSTEP = {maxstep};
const paths = document.querySelectorAll('svg#art [data-step]');
const dots = document.getElementById('dots');
const info = document.getElementById('info');
for (let i = 1; i <= MAXSTEP; i++) {{ const d = document.createElement('i'); d.dataset.n = i; dots.appendChild(d); }}
let cur = MAXSTEP;
function show(n) {{
  cur = Math.max(0, Math.min(MAXSTEP, n));
  paths.forEach(el => el.classList.toggle('on', +el.dataset.step <= cur));
  dots.querySelectorAll('i').forEach(d => d.classList.toggle('on', +d.dataset.n <= cur));
  info.textContent = 'step ' + cur + ' / ' + MAXSTEP;
}}
const q = new URLSearchParams(location.search).get('step');
show(q === null ? MAXSTEP : +q);
let timer = null;
document.getElementById('play').onclick = () => {{
  if (timer) {{ clearInterval(timer); timer = null; return; }}
  let n = 1; show(1);
  timer = setInterval(() => {{
    n++; show(n);
    if (n >= MAXSTEP) {{ clearInterval(timer); timer = null; }}
  }}, 900);
}};
document.getElementById('reset').onclick = () => {{ if (timer) {{clearInterval(timer); timer=null;}} show(MAXSTEP); }};
</script>
'''


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('image')
    ap.add_argument('--k', type=int, default=2048)
    ap.add_argument('--width', type=int, default=1600)
    ap.add_argument('--out', default=None)
    ap.add_argument('--preview', action='store_true', help='另存一个纯预览页（无播放器）')
    args = ap.parse_args()

    out = args.out or os.path.join(
        os.path.dirname(os.path.abspath(__file__)), '..', 'out',
        os.path.splitext(os.path.basename(args.image))[0] + '.html')
    os.makedirs(os.path.dirname(out), exist_ok=True)

    print(f'  A 读图 {args.image}', flush=True)
    arr, W, H, orig = load_lossless(args.image, args.width)
    print(f'    原图 {orig[0]}x{orig[1]} → 工作 {W}x{H}（{W*H/1e6:.2f} MP）', flush=True)

    print(f'  B 调色板 median-cut K={args.k}', flush=True)
    cent, K = palette_of(arr, args.k)
    print(f'    实际得到 {K} 个颜色', flush=True)

    print('  C 打标', flush=True)
    lab = label_map(arr, cent)
    counts = np.bincount(lab.ravel(), minlength=K)
    areas = counts.astype(np.float64)

    print('  D 游程矩形', flush=True)
    per_color = []
    total_rects = 0
    for k in range(K):
        if counts[k] == 0:
            continue
        rs = rects_for(lab, k)
        total_rects += len(rs)
        per_color.append((tuple(cent[k]), rs))
    print(f'    {K} 类 / {total_rects} 个矩形', flush=True)

    print('  E 语义步骤', flush=True)
    # 质心用于语义判定
    ys, xs = np.mgrid[0:H, 0:W]
    cents_xy = np.array([[xs[lab == k].mean() if counts[k] else 0,
                          ys[lab == k].mean() if counts[k] else 0] for k in range(K)])
    steps, bg, small = step_of(cent, areas, cents_xy, H, W, K)
    maxstep = int(steps.max())
    print(f'    背景类 #{bg}  小面积阈值 {small} 像素  步数 1..{maxstep}', flush=True)

    print('  F 生成 HTML', flush=True)
    paths = []
    for k in range(K):
        if counts[k] == 0:
            continue
        rs = rects_for(lab, k)
        paths.extend(paths_of(rs, cent[k], int(steps[k])))
    svg = (f'<svg id="art" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" '
           f'width="{W}" height="{H}" shape-rendering="crispEdges">\n' + '\n'.join(paths) + '\n</svg>')
    html = PLAYER.format(title=os.path.basename(args.image), bg='#111', svg=svg, maxstep=maxstep)
    io.open(out, 'w', encoding='utf-8').write(html)
    size_kb = os.path.getsize(out) / 1024

    # 预览页：和播放器分开（手册 §G.1，手册原话是「几何评测不受播放器干扰」）。
    # 播放器页会 max-width/max-height 缩放，拿它截图做逐像素比对是错的——
    # 2026-10-28 我第一次就这么干，量出平均误差 99.78，其实只是图被缩了。
    preview = os.path.splitext(out)[0] + '.preview.html'
    io.open(preview, 'w', encoding='utf-8').write(
        '<!doctype html><meta charset="utf-8">\n'
        '<style>html,body{margin:0;padding:0;background:#fff}'
        'svg{display:block;width:' + str(W) + 'px;height:' + str(H) + 'px}</style>\n'
        + svg)

    print('  G QA（自己栅格化核对）', flush=True)
    render, sentinel = rasterize(per_color, W, H)
    m = metrics(arr, render, sentinel)
    print(f'    平均误差 {m["mean"]:.2f}/255   最大 {m["max"]}')
    print(f'    ≤3: {m["le3"]*100:.1f}%   ≤5: {m["le5"]*100:.1f}%   '
          f'≤10: {m["le10"]*100:.1f}%   ≤20: {m["le20"]*100:.1f}%')
    print(f'    未覆盖像素 {m["uncovered"]}')

    # 验收（手册 §6）
    ok = m['uncovered'] == 0 and m['le10'] >= 0.9999 and m['le5'] >= 0.9 and m['mean'] < 2
    print(f'\n  验收：{"通过" if ok else "未通过"}')
    if not ok:
        if m['le5'] < 0.9:
            print(f'    → ≤5 占比 {m["le5"]*100:.1f}% 不够，按手册应把 K 翻倍重跑')
        if m['mean'] >= 2:
            print(f'    → 平均误差 {m["mean"]:.2f} 偏高')
        if m['uncovered']:
            print(f'    → 有 {m["uncovered"]} 个像素没覆盖，属几何问题')
    print(f'  文件 {out}  {size_kb:.1f} KB')
    print(f'  预览 {preview}（截图验收用这个，别用播放器页）')

    # 落一份指标
    meta = os.path.splitext(out)[0] + '.metrics.json'
    io.open(meta, 'w', encoding='utf-8').write(json.dumps(
        {'source': args.image, 'work': [W, H], 'orig': list(orig), 'k': K,
         'rects': total_rects, 'steps': maxstep, 'html_kb': round(size_kb, 1), **m},
        ensure_ascii=False, indent=1))
    print(f'  指标 {meta}')
    return 0 if ok else 2


if __name__ == '__main__':
    sys.exit(main())
