@echo off
REM llama.cpp server, port 11600. ASCII only.
REM
REM Measured on 2026-10-28 (RTX 5060 Laptop, 8151 MiB):
REM   1280x720 look   0.86 s prefill  (Ollama was 9.75 s -- it ran CLIP on CPU)
REM   1920x1080 look  2.24 s
REM   idle VRAM 4175 MiB, prefill peak 4503 MiB (peak == idle + 328)
REM
REM Every flag here is something Ollama hid:
REM   --mmproj-offload      vision projector on GPU. Ollama's log said
REM                         "CLIP using CPU backend" and burned 9.2 s there.
REM   --image-min/max-tokens  image token budget. Ollama forces a ~1046 floor,
REM                         so small crops cost the same as full screens.
REM   -fit (default on)     auto-fit to free VRAM, leaving a margin.
REM                         Ollama grabs 90% instead, which is why TTS OOM'd.
setlocal
set DIR=C:\llamacpp
set MODELS=%DIR%\models

cd /d %DIR%

llama-server.exe ^
  -m "%MODELS%\Qwen3-VL-4B-Q4_K_M.gguf" ^
  --mmproj "%MODELS%\mmproj-Q8_0.gguf" ^
  --mmproj-offload ^
  -ngl 99 ^
  -c 6144 ^
  -b 2048 ^
  -ub 1024 ^
  -fa on ^
  -ctk q8_0 ^
  -ctv q8_0 ^
  --jinja ^
  -np 1 ^
  --metrics ^
  --host 127.0.0.1 ^
  --port 11600 ^
  --lora "C:\llamacpp\models\safety-v5-lora.gguf" ^
  --no-warmup

endlocal

