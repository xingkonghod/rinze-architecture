"""图像 I/O helper：给 Node 侧的评测脚本用。

为什么不让评测脚本自己在 Python 里重写一遍决策逻辑：
  策略（采样几次、σ 怎么算、要不要放大）必须和生产代码是同一份，
  否则评测出来的数字和线上行为没关系。
  所以只把「读图 / 缩放 / 裁剪」这些纯 I/O 放在这里。

协议：一行一个 JSON 请求，一行一个 JSON 响应。
  {"op":"load","path":"...","width":1280}
    → {"ok":true,"b64":"...","w":1600,"h":900,"orig":[3840,2160]}
  {"op":"crop","path":"...","rect":{"x1":100,"y1":200,"x2":400,"y2":350},"width":1280}
    → {"ok":true,"b64":"...","w":1200,"h":600}   rect 是 0-1000 归一化
  {"op":"quit"}
"""
import base64
import io
import json
import sys

from PIL import Image


def load(path, width):
    img = Image.open(path).convert('RGB')
    orig = list(img.size)
    if width and img.width > width:
        h = round(img.height * width / img.width)
        img = img.resize((width, h), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format='JPEG', quality=85)
    return {
        'ok': True,
        'b64': base64.b64encode(buf.getvalue()).decode(),
        'w': img.width,
        'h': img.height,
        'orig': orig,
    }


def crop(path, rect, width):
    img = Image.open(path).convert('RGB')
    W, H = img.size
    x1 = max(0, min(W - 1, round(rect['x1'] / 1000 * W)))
    y1 = max(0, min(H - 1, round(rect['y1'] / 1000 * H)))
    x2 = max(x1 + 1, min(W, round(rect['x2'] / 1000 * W)))
    y2 = max(y1 + 1, min(H, round(rect['y2'] / 1000 * H)))
    part = img.crop((x1, y1, x2, y2))
    if width and part.width < width:
        # 放大的意义就在这：小区域拉到模型习惯的宽度
        h = round(part.height * width / part.width)
        part = part.resize((width, h), Image.LANCZOS)
    buf = io.BytesIO()
    part.save(buf, format='JPEG', quality=88)
    return {
        'ok': True,
        'b64': base64.b64encode(buf.getvalue()).decode(),
        'w': part.width,
        'h': part.height,
        'px': [x1, y1, x2, y2],
    }


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            print(json.dumps({'ok': False, 'err': 'bad json'}), flush=True)
            continue
        op = req.get('op')
        try:
            if op == 'quit':
                break
            if op == 'load':
                out = load(req['path'], req.get('width') or 0)
            elif op == 'crop':
                out = crop(req['path'], req['rect'], req.get('width') or 0)
            else:
                out = {'ok': False, 'err': 'unknown op ' + str(op)}
        except Exception as e:
            out = {'ok': False, 'err': f'{type(e).__name__}: {e}'}
        print(json.dumps(out, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
