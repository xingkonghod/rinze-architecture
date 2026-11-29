"""生成 docs/PAPERS-METHODS.md：按凛世部件归纳 292 篇的方法。

分两部分：
  一、按部件（人工判定：补充 / 替换 / 已采纳 / 未来）
  二、全量清单（脚本生成，每篇一行：方法一句话 + 部件 + 状态）

判定口径：
  已采纳  —— 已经在代码或设计里体现
  替换    —— 和现行做法冲突，应当改
  补充    —— 我们缺，且能加
  未来    —— 有价值但现在做不了（要训练/要硬件）
  参考    —— 背景，不改任何东西
"""
import json
import os

BASE = os.path.join(os.environ['USERPROFILE'], 'SCSP', 'papers')
METHODS = os.path.join(BASE, 'methods.jsonl')
OUT = os.path.join(os.environ['USERPROFILE'], 'desktop-rinze', 'docs', 'PAPERS-METHODS.md')

# 人工判定：arxiv 编号前缀 → (状态, 一句话说明)
VERDICT = {
    # —— 已采纳 ——
    '2511.21631': ('已采纳', '坐标用 [0,1000] 归一化；小模型采样参数；基座自带 GUI 训练数据'),
    '2506.03143': ('已采纳', '诊断「让模型输出坐标」是结构性错配'),
    '2510.04039': ('已采纳', '迭代放大，click_text 改切块选择题的依据'),
    '2412.16256': ('已采纳', '纯视觉定位 + 动作历史当上下文'),
    '2510.22954': ('已采纳', '证明「通用助手腔」是行业同质化，不是 bug'),
    '2610.29281': ('已采纳', 'RLVR 会让输出同质化 → 人格训练避开 RLHF'),
    '2610.21405': ('已采纳', '删除不等于找回，记忆必须能验证遗忘'),
    '2507.14799': ('已采纳', '网页 HTML 能注入指令 → 记忆来源溯源'),
    '2606.02965': ('已采纳', '顺从偏差：弃权要和行动同等对待'),
    '2506.15745': ('已采纳', 'KV cache 压缩，免训练'),
    '2410.01162': ('已采纳', '冻结 LLM 也能感知语气'),
    '2610.07444': ('已采纳', '小模型 grounding 把动作词写进 prompt 就够，+5~7 hit@0.10'),

    # —— 替换（与现行做法冲突）——
    '2605.02630': ('替换', '点击不确定时用「token 困惑度」驱动放大，替换现在固定重试；拿不到 logprobs 就采样一致性'),
    '2606.03854': ('替换', 'GUI 操作和模型能力根本错配 → 优先 CLI/API 契约，替换「死磕像素」'),
    '2601.01885': ('替换', '记忆操作全交给模型（存/取/改/摘要/丢弃），替换外部固定管线'),

    # —— 补充 ——
    '2408.09559': ('补充', '子目标管理工作记忆，长任务不绕圈'),
    '2608.24898': ('补充', '无障碍树标准化（UIA 路线的学术版）'),
    '2510.06042': ('补充', '符号规划防长任务幻觉'),
    '2606.11078': ('补充', '带历史的 critic，动作执行前评估'),
    '2608.29606': ('补充', '三路并行记忆 + 来源溯源'),
    '2610.34673': ('补充', '把「选哪些记忆进上下文」变成预算受限推荐'),
    '2606.25161': ('补充', '记忆整合监督：该记什么、该合并什么'),
    '2607.16211': ('补充', '长时记忆结构化，扁平存储丢关系'),
    '2610.12984': ('补充', '从人类演示归纳可复用技能（录屏+键鼠+无障碍树）'),
    '2504.20581': ('补充', '音色克隆基准，替换我们 8 句 ECAPA 的小样本评测'),
    '2508.11273': ('补充', '球面情绪向量做多语言情感 TTS'),
    '2610.08994': ('补充', '低资源日语 ASR 走级联 S2P→P2G'),
    '2409.17146': ('补充', 'Molmo 的 2D pointing 数据集，可做定位训练数据'),

    # —— 未来 ——
    '2606.14695': ('未来', '人格可能只依赖模型一小部分能力，能剪枝到 2B；需要训练'),
    '2509.20971': ('未来', '语音延迟拆解：瓶颈在 TTS，端到端 V2V 才是解法'),
    '2505.00232': ('未来', '边缘 GPU 上扩展大模型推理'),
    '2409.04249': ('未来', '边缘设备流水线推理省显存'),
}


def main():
    rows = [json.loads(l) for l in open(METHODS, encoding='utf-8') if l.strip()]
    print(f'读入 {len(rows)} 条方法')

    # 统计状态
    from collections import Counter
    st = Counter()
    for r in rows:
        v = VERDICT.get(r['id'])
        st[v[0] if v else '参考'] += 1
    print('状态分布：', dict(st))

    lines = []
    A = lines.append
    A('# 292 篇论文的方法归档 · 按凛世部件排列')
    A('')
    A('生成时间：2026-10-28 · 对应提交见 `git log`')
    A('')
    A('> 这份文档回答一个问题：**每篇论文给了什么方法，我们该拿它做什么。**')
    A('> 判定四种：已采纳 / 替换（和现行冲突，应当改）/ 补充（我们缺）/ 未来（现在做不了）。')
    A('')
    A('| 状态 | 数量 |')
    A('|---|---|')
    for k in ('已采纳', '替换', '补充', '未来', '参考'):
        A(f'| {k} | {st.get(k, 0)} |')
    A('')

    # 按部件分组
    A('---')
    A('')
    A('## 全量清单（按部件）')
    A('')
    comp_order = ['听觉', '语音合成', '视觉', '大脑', '记忆', '人格',
                  '工具与操作', '训练', '部署与性能', '安全', '其他']
    for comp in comp_order:
        rs = [r for r in rows if r['component'] == comp]
        if not rs:
            continue
        A(f'### {comp}（{len(rs)} 篇）')
        A('')
        A('| 状态 | 论文 | 方法 |')
        A('|---|---|---|')
        # 有判定的排前面
        rs.sort(key=lambda r: (0 if r['id'] in VERDICT else 1, r['published']))
        for r in rs:
            v = VERDICT.get(r['id'])
            tag = v[0] if v else '参考'
            note = v[1] if v else ''
            title = r['title'].replace('|', '/')[:66]
            method = r['method'].replace('|', '/')[:110]
            if note:
                method = f'**{note}** — {method}' if tag in ('替换', '补充') else f'{note} — {method}'
            A(f'| {tag} | {title} <br>`{r["id"]}` | {method} |')
        A('')

    A('---')
    A('')
    A('## 怎么重新生成')
    A('')
    A('```powershell')
    A('$py = "$env:USERPROFILE\\Irodori-TTS-Server\\.venv\\Scripts\\python.exe"')
    A(f'& $py "{os.path.join(BASE, "extract_methods.py")}"')
    A(f'& $py "{os.path.join(BASE, "make_methods_doc.py")}"')
    A('```')

    open(OUT, 'w', encoding='utf-8').write('\n'.join(lines))
    print(f'写入 {OUT}')
    print(f'  行数 {len(lines)}')


if __name__ == '__main__':
    main()
