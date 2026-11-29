"""本地 ASR 服务：OpenAI 兼容的 /v1/audio/transcriptions。

为什么做成服务而不是内嵌：
  1. AIRI 如果支持 OpenAI 兼容的 STT，直接指过来就能用
  2. 自己的耳朵（ear.py）也能调
  3. whisper 模型只加载一次，谁调都复用

启动前必须把 torch 的 DLL 目录加进 PATH，否则 ctranslate2 报
"cublas64_12.dll is not found"（Windows 上 torch 把 CUDA 运行库
放在 site-packages/torch/lib，没有放进系统 PATH）。
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))

# 必须在 import ctranslate2 之前把 torch\lib 塞进 PATH
for _p in [
    os.path.join(HERE, '..', 'Irodori-TTS-Server', '.venv', 'Lib', 'site-packages', 'torch', 'lib'),
    os.path.join(os.environ.get('USERPROFILE', ''), 'Irodori-TTS-Server', '.venv',
                 'Lib', 'site-packages', 'torch', 'lib'),
]:
    _p = os.path.abspath(_p)
    if os.path.isdir(_p) and _p not in os.environ.get('PATH', ''):
        os.environ['PATH'] = _p + os.pathsep + os.environ.get('PATH', '')

import io
import tempfile
import time

import numpy as np
import soundfile as sf
import uvicorn
from fastapi import FastAPI, File, Form, UploadFile
from fastapi.responses import JSONResponse
from faster_whisper import WhisperModel

PORT = int(os.environ.get('RINZE_ASR_PORT', '8090'))
MODEL = os.environ.get('RINZE_ASR_MODEL', 'small')
DEVICE = os.environ.get('RINZE_ASR_DEVICE', 'cpu')
COMPUTE = os.environ.get('RINZE_ASR_COMPUTE', 'int8')
# 她主要说日语，但中英也要认得出。auto 会让模型自己判，
# 短句容易误判，所以默认偏向日语。
DEFAULT_LANG = os.environ.get('RINZE_ASR_LANG', 'ja')

app = FastAPI(title='rinze-asr', version='1.0')
_model = None


def get_model():
    global _model
    if _model is None:
        t0 = time.time()
        print(f'[asr] 加载 whisper {MODEL} on {DEVICE} ...', flush=True)
        _model = WhisperModel(MODEL, device=DEVICE, compute_type=COMPUTE)
        print(f'[asr] 加载完成 {time.time() - t0:.1f}s', flush=True)
    return _model


def transcribe_bytes(data: bytes, language: str | None):
    wav, sr = sf.read(io.BytesIO(data), dtype='float32', always_2d=True)
    mono = wav.mean(axis=1)
    if sr != 16000:
        n = int(round(len(mono) * 16000 / sr))
        idx = np.linspace(0, len(mono) - 1, n)
        mono = np.interp(idx, np.arange(len(mono)), mono).astype(np.float32)
    model = get_model()
    segs, info = model.transcribe(
        mono,
        language=language or None,
        condition_on_previous_text=False,
        # 外面（ear.py）已经做过能量断句，这里再过滤一次会把短句吃掉。\n        vad_filter=False,
        beam_size=5,
    )
    text = ''.join(s.text for s in segs).strip()
    return text, info


@app.get('/health')
def health():
    return {'ok': True, 'model': MODEL, 'device': DEVICE,
            'loaded': _model is not None, 'default_language': DEFAULT_LANG}


@app.post('/v1/audio/transcriptions')
async def transcriptions(
    file: UploadFile = File(...),
    model: str = Form('whisper-1'),
    language: str = Form(None),
    response_format: str = Form('json'),
):
    t0 = time.time()
    data = await file.read()
    if not data:
        return JSONResponse({'error': {'message': '空文件'}}, status_code=400)

    # 'auto' 表示让 whisper 自己判语言。这一点很关键：
    # 之前把语言写死成日语，用户说英语会被强行转写成同音的日文，
    # 下游完全看不懂他说了什么。
    lang = (language or '').strip().lower()
    if lang == 'auto':
        lang = None
    elif not lang:
        lang = DEFAULT_LANG

    try:
        text, info = transcribe_bytes(data, lang)
    except Exception as e:
        return JSONResponse({'error': {'message': f'{type(e).__name__}: {e}'}}, status_code=500)
    dt = time.time() - t0
    print(f'[asr] {dt:.2f}s  lang={info.language}  p={info.language_probability:.2f}  {text[:60]}', flush=True)
    if response_format == 'text':
        from fastapi.responses import PlainTextResponse
        return PlainTextResponse(text)
    return {'text': text, 'language': info.language,
            'duration': info.duration, 'elapsed': round(dt, 3)}


if __name__ == '__main__':
    print(f'[asr] http://127.0.0.1:{PORT}/v1/audio/transcriptions  model={MODEL} device={DEVICE}', flush=True)
    # 起来就先加载，避免第一次请求等 3 秒
    try:
        get_model()
    except Exception as e:
        print(f'[asr] 预热失败（请求时再试）: {e}', flush=True)
    uvicorn.run(app, host='127.0.0.1', port=PORT, log_level='warning')
