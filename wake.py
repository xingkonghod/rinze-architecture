"""唤醒词 + 声纹：决定「该不该理这句话」。

为什么需要：
  2026-10-28 下午，麦克风把她舍友打游戏的声音全收了进去——
  两小时里记了 196 条"用户说的话"，全是游戏音和杂音，她也逐条回了。
  记忆被灌满，她还以为那些是他说的话。

两道门：
  1. 唤醒词：听到「凛世」才醒，醒来后 30 秒内不用再叫。
     没有声纹也能用，是最低成本的方案。
  2. 声纹：只有他的声音能唤醒。挡住舍友偶尔喊一声的情况。

声纹为什么不做成独立服务：
  ECAPA 在 CPU 上跑一句 3 秒的音频约 0.1 秒，加载一次约 3 秒。
  放进进程里常驻最省事；单独开服务反而多一层要维护的东西。
"""
import os

import numpy as np

# 唤醒词的各种写法。ASR 对日语人名识别不稳，
# 「凛世」常被写成「林世」「林静」「リンゼ」之类，所以多收几个。
WAKE_WORDS = (
    '凛世', '凛世酱', '凛世ちゃん',
    '林世', '林静', '林氏', '临世', '凛星', '林生',
    'りんぜ', 'リンゼ', 'リンセ', 'りんせ', 'リンセン', 'リンドル',
    'rinze', 'rinsei', 'linze', 'rinse',
)

# 醒来后多久内不用再叫名字
AWAKE_SECONDS = 30.0

VOICEPRINT = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                          'voices', 'user-voiceprint.npy')
# 余弦相似度阈值。实测同一人不同句子之间约 0.55-0.85，
# 不同人之间 0.1-0.35，取 0.42 偏保守（宁可少认，不要错认）。
SPEAKER_THRESHOLD = float(os.environ.get('RINZE_SPEAKER_THRESHOLD', '0.42'))


def split_wake(text):
    """切出唤醒词。返回 (剩下的话, 是否叫了她)。

    用正则做，因为要忽略大小写：「Rinze 你好」里的 Rinze 开头是大写，
    直接 str.replace('rinze', ...) 匹配不到，唤醒词就留在句子里了。
    """
    import re
    t = str(text or '').strip()
    hit = False
    for w in WAKE_WORDS:
        pat = re.compile(re.escape(w), re.IGNORECASE)
        if pat.search(t):
            t = pat.sub(' ', t)
            hit = True
    t = ' '.join(t.split()).strip(' ，,。.！!？?、~·')
    return t, hit


class SpeakerVerifier:
    """声纹校验。没有注册过就返回 None，调用方按「不校验」处理。"""

    def __init__(self, model_dir=None):
        self.ok = False
        self.encoder = None
        self.ref = None
        model_dir = model_dir or os.path.join(os.environ['USERPROFILE'], 'ecapa-model')
        if not os.path.exists(VOICEPRINT):
            return
        if not os.path.exists(model_dir):
            return
        try:
            import torch
            from speechbrain.inference.speaker import EncoderClassifier
            # 直接用普通目录加载：Windows 上 speechbrain 默认把 HF 缓存符号链接到
            # savedir，普通用户没权限建符号链接（WinError 1314）。
            self.encoder = EncoderClassifier.from_hparams(
                source=model_dir, savedir=model_dir,
                run_opts={'device': 'cpu'},
            )
            self.ref = np.load(VOICEPRINT)
            self.torch = torch
            self.ok = True
        except Exception as e:
            print(f'  [声纹] 加载失败，改为不校验：{type(e).__name__}: {e}', flush=True)

    def embed(self, audio):
        """audio 是 16k float32 的 numpy 一维数组。"""
        if not self.ok:
            return None
        wav = self.torch.from_numpy(np.asarray(audio, dtype=np.float32)).unsqueeze(0)
        with self.torch.no_grad():
            e = self.encoder.encode_batch(wav).squeeze().cpu().numpy()
        n = np.linalg.norm(e)
        return e / n if n else e

    def similarity(self, audio):
        if not self.ok:
            return None
        e = self.embed(audio)
        if e is None:
            return None
        return float(np.dot(e, self.ref))

    def is_user(self, audio, threshold=None):
        s = self.similarity(audio)
        if s is None:
            return True, None      # 没注册过就不拦
        th = SPEAKER_THRESHOLD if threshold is None else threshold
        return s >= th, s


def enroll(samples):
    """把若干段音频的嵌入平均成一份声纹。samples 是 16k float32 数组列表。"""
    verifier = SpeakerVerifier.__new__(SpeakerVerifier)
    verifier.ok = False
    tmp = SpeakerVerifier()
    # 没有现成的注册文件也要能算嵌入，所以这里单独加载一次
    import torch
    from speechbrain.inference.speaker import EncoderClassifier
    model_dir = os.path.join(os.environ['USERPROFILE'], 'ecapa-model')
    enc = EncoderClassifier.from_hparams(source=model_dir, savedir=model_dir,
                                        run_opts={'device': 'cpu'})
    vecs = []
    for a in samples:
        wav = torch.from_numpy(np.asarray(a, dtype=np.float32)).unsqueeze(0)
        with torch.no_grad():
            e = enc.encode_batch(wav).squeeze().cpu().numpy()
        n = np.linalg.norm(e)
        if n:
            vecs.append(e / n)
    if not vecs:
        return None
    mean = np.mean(vecs, axis=0)
    mean = mean / np.linalg.norm(mean)
    os.makedirs(os.path.dirname(VOICEPRINT), exist_ok=True)
    np.save(VOICEPRINT, mean)
    del verifier, tmp
    return mean, len(vecs)
