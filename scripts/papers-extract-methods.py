"""把 292 篇论文的「方法一句话」抽出来，按凛世的部件归类。

产出中间文件：SCSP/papers/methods.jsonl
  每行：id / title / topic / published / component / method / signal

component 是按标题+摘要关键词归的部件；signal 是给人工定判定用的线索
（含 conflict 标记的表示这篇可能和现行做法冲突）。
"""
import json
import os
import re

BASE = os.path.join(os.environ['USERPROFILE'], 'SCSP', 'papers')
IDX = os.path.join(BASE, 'index.jsonl')
OUT = os.path.join(BASE, 'methods.jsonl')

# 部件 → 关键词（命中即归入该部件，可多个）
COMPONENTS = {
    '听觉': ['asr', 'speech recognition', 'whisper', 'speech enhancement',
             'voice activity', 'transcri', 'speech-to-text', 'phoneme'],
    '语音合成': ['tts', 'text-to-speech', 'voice cloning', 'vocoder', 'prosody',
                 'emotional speech synthesis', 'speech synthesis', 'zero-shot tts'],
    '视觉': ['vlm', 'vision-language', 'visual grounding', 'screenshot', 'ocr',
             'image restoration', 'super-resolution', 'object detection',
             'multimodal large language', 'mllm', 'gui grounding', 'screen'],
    '大脑': ['llm', 'reasoning', 'prompt', 'planning', 'tool', 'agent',
             'chain-of-thought', 'alignment', 'rlhf', 'verifier'],
    '记忆': ['memory', 'recall', 'retrieval', 'rag', 'long-context', 'kv cache',
             'context window', 'forget'],
    '人格': ['persona', 'role-play', 'character', 'dialogue', 'emotion',
             'companion', 'vtuber', 'jailbreak'],
    '工具与操作': ['computer use', 'gui agent', 'automation', 'mouse', 'keyboard',
                   'click', 'uiautomation', 'accessibility tree', 'web agent',
                   'skill induction', 'agent-native'],
    '训练': ['lora', 'fine-tun', 'distill', 'dpo', 'rlvr', 'qlora', 'adapter',
             'parameter-efficient', 'pruning', 'nas'],
    '部署与性能': ['latency', 'vram', 'quantization', 'inference', 'efficient',
                   'on-device', 'edge device', 'compression', 'streaming'],
    '安全': ['injection', 'attack', 'backdoor', 'safety', 'poisoning',
             'jailbreak', 'privacy', 'watermark'],
}

# 可能和现行实现冲突的线索
CONFLICT_HINTS = {
    '电脑操作': ['cli', 'command', 'api', 'structured', 'agent-native', 'misalign',
               'brittle', 'pixel-level'],
    '视觉定位': ['training-free', 'uncertainty', 'perplexity', 'zoom', 'refine',
               'iterative', 'coordinate-free', 'multi-patch'],
    '记忆': ['unified', 'learned', 'policy', 'tool-based', 'forget', 'discard',
           'schema evolution', 'hierarchical'],
    '人格': ['prune', 'lightweight', 'consistent', 'sentiment', 'negative'],
    '云端模型': ['thinking', 'reasoning_tokens', 'effort'],
    '工具注入': ['tool selection', 'tool retrieval', 'fewer tools', 'tool set'],
}

METHOD_PATTERNS = [
    r'(?i)\bwe (?:propose|present|introduce|develop|design|build)\s+(.{20,180})',
    r'(?i)\bin this (?:paper|work),? (?:we|this paper) (?:propose|present|introduce)\s+(.{20,180})',
    r'(?i)\bour (?:method|approach|framework|key (?:insight|idea|contribution))\s+(?:is|are)\s+(.{20,180})',
    r'(?i)\b(?:the )?key (?:insight|idea) is that\s+(.{20,180})',
]


def sentences(text):
    t = re.sub(r'\s+', ' ', str(text or ''))
    return re.split(r'(?<=[.!?])\s+', t)


def method_sentence(row):
    ab = row.get('abstract') or ''
    for pat in METHOD_PATTERNS:
        m = re.search(pat, ab)
        if m:
            s = m.group(1).strip().rstrip('.,;')
            return s[:200]
    # 退路：摘要里第一个较长句子
    for s in sentences(ab):
        if len(s) > 60:
            return s[:200]
    return str(ab)[:200]


# 一篇论文可能命中多个部件。表格里只列一次，所以要定主部件。
# 顺序 = 从具体到笼统：安全和听觉最具体，大脑几乎啥都沾（llm/agent），放最后兜底。
PRIORITY = ['安全', '听觉', '语音合成', '视觉', '工具与操作',
            '记忆', '人格', '训练', '部署与性能', '大脑']


def classify(row):
    blob = (row.get('title', '') + ' ' + row.get('abstract', '')).lower()
    hits = []
    for comp, keys in COMPONENTS.items():
        if any(k in blob for k in keys):
            hits.append(comp)
    return hits or ['其他']


def primary(hits):
    for p in PRIORITY:
        if p in hits:
            return p
    return hits[0] if hits else '其他'


def signal(row, components):
    blob = (row.get('title', '') + ' ' + row.get('abstract', '')).lower()
    out = []
    for comp, keys in CONFLICT_HINTS.items():
        if any(k in blob for k in keys):
            out.append(comp)
    return out


def main():
    rows = [json.loads(l) for l in open(IDX, encoding='utf-8') if l.strip()]
    print(f'读入 {len(rows)} 篇')
    with open(OUT, 'w', encoding='utf-8') as f:
        for r in rows:
            comps = classify(r)
            rec = {
                'id': r['id'].split('v')[0],
                'title': r['title'],
                'topic': r['topic'],
                'published': r['published'][:10],
                'components': comps,
                'component': primary(comps),
                'method': method_sentence(r),
                'conflict_hint': signal(r, comps),
            }
            f.write(json.dumps(rec, ensure_ascii=False) + '\n')
    print(f'写出 {OUT}')

    # 统计
    from collections import Counter
    c = Counter()
    for r in rows:
        for comp in classify(r):
            c[comp] += 1
    print('\n部件分布：')
    for k, v in c.most_common():
        print(f'  {v:4d}  {k}')


if __name__ == '__main__':
    main()
