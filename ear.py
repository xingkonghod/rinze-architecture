"""耳朵：麦克风 → 断句 → ASR → brain → 语音回复。

她的听觉闭环，独立于 AIRI 的文字聊天窗口。

用法：
    python ear.py                 # 一直听
    python ear.py --once          # 只听一句
    python ear.py --text "你好"    # 不走麦克风，直接测文字链路
    python ear.py --calibrate     # 只标定环境噪声，不对话

设计取舍：
  · 断句用能量阈值 + 迟滞，不用神经网络 VAD —— 少一个模型，少一份显存
  · 说话中（她在播放语音）不收音，避免自己听自己
  · 阈值开机自动标定：先听 1 秒环境噪声，再定门槛
"""
import argparse
import io
import json
import os
import sys
import time
import urllib.error
import urllib.request
import wave

import numpy as np

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

ASR = os.environ.get('RINZE_ASR', 'http://127.0.0.1:8090')
BRAIN = os.environ.get('RINZE_BRAIN', 'http://127.0.0.1:11500')
TTS = os.environ.get('RINZE_TTS', 'http://127.0.0.1:8089')

SHARED = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'shared')
PAUSE = os.path.join(SHARED, 'ear.pause')
TOKEN_FILE = os.path.join(SHARED, 'brain.token')


def brain_headers():
    """brain 现在要 token；TTS/ASR 不需要。"""
    try:
        with open(TOKEN_FILE, 'r', encoding='utf-8') as f:
            t = f.read().strip()
        return {'Authorization': 'Bearer ' + t} if t else {}
    except Exception:
        return {}

# 唤醒词和声纹。没有唤醒词的时候，舍友打游戏的声音会全被记进记忆——
# 2026-10-28 下午就是这么灌进去 196 条的。
try:
    from wake import split_wake, SpeakerVerifier, AWAKE_SECONDS
except Exception as _e:  # 唤醒模块缺失时退化成"什么都理"
    print(f'[ear] 唤醒模块不可用（{_e}），将回应所有声音', flush=True)

    def split_wake(text):
        return str(text or ''), True

    AWAKE_SECONDS = 0

    class SpeakerVerifier:
        def __init__(self, *a, **k):
            self.ok = False

        def is_user(self, audio, threshold=None):
            return True, None

SR = 16000
BLOCK = 1024                 # 64ms
START_BLOCKS = 3             # 连续 3 块超阈值算开口
END_SILENCE = 1.0            # 静音 1 秒算说完
MAX_UTTER = 20.0             # 单句最长 20 秒
MIN_UTTER = 0.35             # 太短的当噪声丢掉


def post_json(url, obj, timeout=300, binary=False, headers=None):
    data = json.dumps(obj).encode('utf-8')
    h = {'Content-Type': 'application/json'}
    h.update(headers or {})
    req = urllib.request.Request(url, data=data, headers=h)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read()
    return raw if binary else json.loads(raw)


def post_multipart(url, field, filename, blob, extra=None, timeout=120):
    boundary = '----rinze' + str(int(time.time() * 1000))
    parts = []
    for k, v in (extra or {}).items():
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    parts.append(
        f'--{boundary}\r\nContent-Disposition: form-data; name="{field}"; filename="{filename}"\r\n'
        f'Content-Type: audio/wav\r\n\r\n'.encode() + blob + b'\r\n')
    parts.append(f'--{boundary}--\r\n'.encode())
    body = b''.join(parts)
    req = urllib.request.Request(url, data=body, headers={
        'Content-Type': f'multipart/form-data; boundary={boundary}'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def to_wav_bytes(samples: np.ndarray, sr=SR) -> bytes:
    pcm = (np.clip(samples, -1, 1) * 32767).astype('<i2')
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(np.square(x)) + 1e-12))


class Ear:
    def __init__(self, args):
        self.args = args
        self.threshold = 0.012
        self.noise = 0.0007
        self.speaking = False
        # 端点检测两个门槛：先"疑似说完"，再"真说完"。
        # 中间他又开口了，就取消疑似、接着录同一条。
        self.tentative_s = float(getattr(args, 'tentative', 0.9))
        self.final_s = float(getattr(args, 'end_silence', 1.8))
        # 唤醒状态：叫过名字后这段时间内不用再叫
        # 麦克风：数字是设备编号。蓝牙耳机在 WASAPI 下编号会变，
        # 所以支持按名字片段找（OPPO / Realtek）。
        self.device = None
        dev = getattr(args, 'device', None)
        if dev:
            try:
                self.device = int(dev)
            except (TypeError, ValueError):
                self.device = dev
        # 边聊边录：把每句话存下来，事后用来建声纹
        self.capture_dir = getattr(args, 'capture', None)
        if self.capture_dir:
            os.makedirs(self.capture_dir, exist_ok=True)
            print(f'[ear] 录音模式：每句话存到 {self.capture_dir}', flush=True)
        self.awake_until = 0.0
        self.require_wake = not getattr(args, 'no_wake', False)
        # 声纹：注册过才校验
        self.verifier = None
        if not getattr(args, 'no_speaker', False):
            try:
                self.verifier = SpeakerVerifier()
                if getattr(self.verifier, 'ok', False):
                    print('[ear] 声纹已加载，只认注册过的声音', flush=True)
                else:
                    print('[ear] 没注册声纹，只靠唤醒词', flush=True)
            except Exception as e:
                print(f'[ear] 声纹初始化失败：{e}', flush=True)
        print(f'[ear] 端点：静音 {self.tentative_s:.1f}s 疑似说完 / '
              f'{self.final_s:.1f}s 算真说完', flush=True)

    def _dev_kw(self):
        return {'device': self.device} if getattr(self, 'device', None) is not None else {}

    def save_capture(self, audio, text):
        """把一句话的音频存下来，文件名带时间和识别结果。

        为什么存 ASR 文本：之后建声纹时，能先按文本长度筛掉「嗯」「啊」这类，
        也方便人工确认这段到底是不是他在说话。
        """
        if not getattr(self, 'capture_dir', None):
            return
        try:
            import re
            import wave
            stamp = time.strftime('%Y%m%d-%H%M%S')
            p = os.path.join(self.capture_dir, f'{stamp}.wav')
            with wave.open(p, 'wb') as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(SR)
                w.writeframes((np.clip(audio, -1, 1) * 32767).astype(np.int16).tobytes())
            safe = re.sub(r'\s+', ' ', text)[:60]
            with open(os.path.join(self.capture_dir, 'index.jsonl'), 'a', encoding='utf-8') as f:
                f.write(json.dumps({'file': os.path.basename(p), 'text': safe,
                                    'sec': round(len(audio) / SR, 2)}, ensure_ascii=False) + '\n')
        except Exception as e:
            print(f'  [录音保存失败] {type(e).__name__}: {e}', flush=True)

    # ---------- 标定 ----------
    def calibrate(self, sd, seconds=1.0):
        print('[ear] 标定环境噪声，请先安静 1 秒 ...', flush=True)
        blocks = int(seconds * SR / BLOCK)
        vals = []
        with sd.InputStream(samplerate=SR, channels=1, dtype='float32', blocksize=BLOCK,
                                **(self._dev_kw() if hasattr(self, '_dev_kw') else {})) as st:
            for _ in range(blocks):
                data, _overflow = st.read(BLOCK)
                vals.append(rms(data[:, 0]))
        noise = float(np.median(vals)) if vals else 0.005
        # 门槛 = 噪声中位数 * 4，但至少 0.008（安静房间也能触发）
        self.noise = noise
        self.threshold = max(0.005, noise * 4.0)
        print(f'[ear] 环境噪声 {noise:.5f} → 触发阈值 {self.threshold:.5f}', flush=True)
        return self.threshold

    # ---------- 听一句 ----------
    def listening_enabled(self):
        """有 shared/ear.pause 就不听。想让她闭嘴时摸一下这个文件即可。"""
        return not os.path.exists(PAUSE)

    def listen_once(self, sd):
        """录到一句就返回，否则返回 None。

        端点检测是两段式：
          静音到 TENTATIVE 秒 → 只是"疑似说完"，不打标点，继续听着
          静音到 FINAL 秒     → 真结束
          中间又出声          → 取消疑似，接着录同一条

        为什么要两段：人说一句话中间会有 0.5-1.5 秒的停顿（换气、措辞）。
        一段式阈值必然两头不讨好——短了就切碎，长了就干等。

        另外噪声基线是滑动估计的，不是开机标定一次就完事：
        说完话以后麦克风的底噪会变，用绝对阈值会判不出静音，于是一直等。
        """
        from collections import deque
        buf = []
        # 预录缓冲：留住说话前 1 秒的音频，否则第一个音节会被切掉
        pre = deque(maxlen=int(1.0 * SR / BLOCK))
        silent_blocks = 0
        voiced_blocks = 0
        started = False
        tentative = False
        max_blocks = int(MAX_UTTER * SR / BLOCK)
        tent_blocks = int(self.tentative_s * SR / BLOCK)
        final_blocks = int(self.final_s * SR / BLOCK)
        # 滑动噪声基线：最近 2 秒的 RMS 中位数
        recent = deque(maxlen=int(2.0 * SR / BLOCK))

        with sd.InputStream(samplerate=SR, channels=1, dtype='float32', blocksize=BLOCK,
                                **(self._dev_kw() if hasattr(self, '_dev_kw') else {})) as st:
            while True:
                data, _ = st.read(BLOCK)
                mono = data[:, 0]
                level = rms(mono)
                recent.append(level)
                floor = float(np.median(recent)) if recent else self.noise
                # 出声门槛：比底噪高 3 倍，且不低于标定值
                on_level = max(self.threshold, floor * 3.0)
                # 静音门槛：比底噪高一点就算静音（迟滞，避免抖动）
                off_level = max(self.threshold * 0.6, floor * 1.8)

                if not started:
                    pre.append(mono)
                    if level > on_level:
                        voiced_blocks += 1
                        if voiced_blocks >= START_BLOCKS:
                            started = True
                            buf = list(pre)          # 接上预录
                            silent_blocks = 0
                            tentative = False
                            print(f'  · 开口（底噪 {floor:.5f}）...', end='', flush=True)
                    else:
                        voiced_blocks = 0
                    continue

                buf.append(mono)
                if level < off_level:
                    silent_blocks += 1
                else:
                    if tentative:
                        print('  … 又说了，接着听', flush=True)
                        tentative = False
                    silent_blocks = 0

                # 第一段：疑似说完
                if not tentative and silent_blocks >= tent_blocks:
                    tentative = True
                    print(f'\r  · 静了 {self.tentative_s:.1f}s，等一下…', end='', flush=True)

                # 第二段：真结束
                if silent_blocks >= final_blocks or len(buf) >= max_blocks:
                    break

        audio = np.concatenate(buf)
        dur = len(audio) / SR
        if dur < MIN_UTTER:
            print(f'\r  · 太短（{dur:.2f}s），丢弃', flush=True)
            return None
        print(f' 说完 {dur:.1f}s', flush=True)
        return audio

    # ---------- 完整一轮 ----------
    def turn(self, audio):
        wav = to_wav_bytes(audio)
        t0 = time.time()
        try:
            r = post_multipart(f'{ASR}/v1/audio/transcriptions', 'file', 'utt.wav', wav,
                               {'language': self.args.lang})
        except Exception as e:
            print(f'  [ASR 失败] {type(e).__name__}: {e}', flush=True)
            return
        text = (r.get('text') or '').strip()
        if len(text) < 2:
            return

        # 边聊边录：先存音频，再往下走
        self.save_capture(audio, text)

        # 声纹：先看是不是他本人。没注册过就不拦。
        ok_spk, sim = self.verifier.is_user(audio) if self.verifier else (True, None)
        if not ok_spk:
            print(f'  别人的声音（相似度 {sim:.2f}），不理：{text[:30]}', flush=True)
            return

        # 唤醒词：叫了名字就醒，醒来 30 秒内不用再叫。
        body, woke = split_wake(text)
        now = time.time()
        if woke:
            self.awake_until = now + AWAKE_SECONDS
            print(f'  ✓ 叫她了 → 接下来 {AWAKE_SECONDS:.0f} 秒免唤醒', flush=True)
        elif self.require_wake and now > self.awake_until:
            why = '（没叫「凛世」）' if AWAKE_SECONDS > 0 else '（唤醒关闭，但这条被跳过）'
            print(f'  跳过{why}：{text[:40]}', flush=True)
            return

        # 唤醒词之后没有别的话，就只应一声
        if woke and len(body) < 2:
            self.speaking = True
            try:
                play('……在。')
            finally:
                self.speaking = False
            return
        if len(body) >= 2:
            text = body
        print(f'  你（{time.time() - t0:.1f}s）: {text}', flush=True)

        t1 = time.time()
        try:
            resp = post_json(f'{BRAIN}/v1/chat/completions', {
                'messages': [{'role': 'user', 'content': text}],
                'stream': False,
            }, headers=brain_headers())
            reply = resp['choices'][0]['message'].get('content') or ''
        except Exception as e:
            print(f'  [brain 失败] {type(e).__name__}: {e}', flush=True)
            return
        print(f'  凛世（{time.time() - t1:.1f}s）: {reply}', flush=True)
        if not reply.strip():
            return

        # 说话时先停一下收音，避免听自己
        self.speaking = True
        try:
            play(reply)
        finally:
            self.speaking = False


def play(text):
    """合成并播放。失败就只显示文字。"""
    import sounddevice as sd
    import soundfile as sf
    t0 = time.time()
    try:
        raw = post_json(f'{TTS}/v1/audio/speech', {
            'model': 'irodori-tts', 'input': text, 'voice': 'rinze',
            'response_format': 'wav',
        }, timeout=600, binary=True)
    except Exception as e:
        print(f'  [TTS 失败] {type(e).__name__}: {e}', flush=True)
        return
    try:
        data, sr = sf.read(io.BytesIO(raw), dtype='float32', always_2d=True)
        sd.play(data, sr)
        sd.wait()
        print(f'  语音 {len(data) / sr:.1f}s，总 {time.time() - t0:.1f}s', flush=True)
    except Exception as e:
        print(f'  [播放失败] {type(e).__name__}: {e}', flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--once', action='store_true', help='只听一句')
    ap.add_argument('--text', help='跳过麦克风，直接测文字链路')
    ap.add_argument('--calibrate', action='store_true', help='只标定噪声')
    ap.add_argument('--tentative', type=float, default=0.9, help='静音多少秒算疑似说完')
    ap.add_argument('--end-silence', dest='end_silence', type=float, default=1.8, help='静音多少秒算真说完')
    ap.add_argument('--lang', default='auto', help='ASR 语言；auto 让模型自己判（中日英都认）')
    ap.add_argument('--no-wake', dest='no_wake', action='store_true', help='不要唤醒词，听到什么就理什么')
    ap.add_argument('--no-speaker', dest='no_speaker', action='store_true', help='不校验声纹')
    ap.add_argument('--device', help='麦克风：数字编号或名字片段（OPPO / Realtek）')
    ap.add_argument('--capture', help='把每句话存到这个目录，用来事后建声纹')
    args = ap.parse_args()

    ear = Ear(args)

    if args.text:
        ear.turn_text(args.text)
        return

    import sounddevice as sd
    ear.calibrate(sd)
    if args.calibrate:
        return

    print('[ear] 开始听 ... (Ctrl+C 退出)', flush=True)
    try:
        paused_shown = False
        while True:
            if not ear.listening_enabled():
                if not paused_shown:
                    print(f'[ear] 暂停中（存在 {PAUSE}），继续等 ...', flush=True)
                    paused_shown = True
                time.sleep(1.0)
                continue
            paused_shown = False
            audio = ear.listen_once(sd)
            if audio is not None:
                ear.turn(audio)
            if args.once:
                break
    except KeyboardInterrupt:
        print('\n[ear] 停。', flush=True)


# 文字直通（不用麦克风，便于测链路）
def _turn_text(self, text):
    print(f'  你: {text}', flush=True)
    t1 = time.time()
    try:
        resp = post_json(f'{BRAIN}/v1/chat/completions', {
            'messages': [{'role': 'user', 'content': text}], 'stream': False}, headers=brain_headers())
        reply = resp['choices'][0]['message'].get('content') or ''
    except Exception as e:
        print(f'  [brain 失败] {type(e).__name__}: {e}', flush=True)
        return
    print(f'  凛世（{time.time() - t1:.1f}s）: {reply}', flush=True)
    play(reply)


Ear.turn_text = _turn_text

if __name__ == '__main__':
    main()
