"""N1 结果记录：mmproj 量化。"""
import io

P = r'%USERPROFILE%\desktop-rinze\docs\PAPERS-READING-LOG.md'

DOC = """
---

## 2026-10-28 mmproj 量化实测（N1 完成，但结论是「没解决问题」）

### 做了什么

```
llama-quantize.exe models\\mmproj-F16.gguf models\\mmproj-Q8_0.gguf Q8_0
797 MB -> 430 MB，量化本身 6.7 秒
```

keepalive 和 start-llama-server.bat 都改成指向 Q8_0。

### 结果

| 指标 | 量化前 | 量化后 |
|---|---|---|
| 模型常驻显存 | 4507 MiB | **4055 MiB**（省 452） |
| 视觉准确率（12 行测试） | 3/3 | **3/3** |
| 视觉速度 | 0.86 秒 | **0.90 秒** |
| TTS CPU 声码器峰值 | 6638 | **7359**（余量 792） |
| TTS GPU 声码器峰值 | 7722 | **7852**（余量 299） |

**准确率没掉、速度没变、常驻省了 452 MiB。这部分是干净的。**

### 但 TTS 的峰值反而更高了

量化省的 452 MiB 被 TTS 的峰值增长吃掉了，而且吃得更多。

**原因我认为是测量本身不稳定**：TTS 的增量在不同轮次测出来是
+2131 / +3303 / +3215 / +3797 MB，波动 ±600 MB。
这来自 torch 的缓存分配器——每次留下的碎片不一样。

**所以要诚实地说：TTS 峰值这个数字，单次测量不可靠，误差至少 ±600 MiB。**

### 结论修正

我原来以为「省 763 MiB 就能让 GPU 声码器变安全」，**这个推理错了**。
实测量化后 GPU 声码器峰值 7852，余量只剩 299——比量化前更危险。

**真正的结论：8 GB 卡上，4B 视觉模型 + Irodori TTS 怎么配都紧。**
- 常驻省了（452 MiB，这个确定）
- 但两者同开时峰值都在 7300-7850 之间，没有一个配置是宽松的

### 一个副作用

TTS 热句速度波动很大：GPU 声码器这次 11.0 秒，之前 2.89 秒；
CPU 声码器 6.2 秒（之前 6.1 秒）。GPU 那个 11 秒可能是和 llama-server
抢显存导致的偶发。

### 下一步该做的

不是继续压显存，而是**让 TTS 和视觉不要同时用 GPU**：
- TTS 合成时视觉暂停（`shared/busy` 标记已经在做类似的事）
- 或者 TTS 走独立进程时先让 llama-server 释放 KV
"""


def main():
    s = io.open(P, encoding='utf-8').read()
    if 'mmproj 量化实测' in s:
        print('  已有记录')
        return
    io.open(P, 'w', encoding='utf-8').write(s.rstrip() + '\n' + DOC)
    print('  已写入 mmproj 量化记录')


if __name__ == '__main__':
    main()
