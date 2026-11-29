#!/usr/bin/env python3
"""Measure llama-tts peak VRAM with a hard watchdog.

Why this exists: the driver on this machine has crashed twice around 7800 MiB.
The TTS process is killed the moment total VRAM crosses --ceiling-mib, so a bad
run costs a killed process instead of a dead display driver.

ASCII only: this machine reads .ps1/.py comments in some tools as ANSI.

Usage:
  python scripts/tts_peak_probe.py --confirm --label 0.6b-default \
      --model C:\\llamacpp\\models\\qwen3-tts-0.6b-q4km.gguf \
      --mmproj C:\\llamacpp\\models\\qwen3-tts-0.6b-mmproj-q8.gguf \
      --speaker "C:\\Users\\<user>\\Desktop\\rinze-ref.wav" \
      --out-wav results\\tts-0.6b-default.wav
"""

import argparse
import csv
import ctypes
import datetime as dt
import json
import os
import socket
import statistics
import subprocess
import sys
import time
import wave

TTS_EXE = r"C:\llamacpp\llama-tts.exe"
TTS_CWD = r"C:\llamacpp"
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RESULTS = os.path.join(REPO, "results")
SHARED = os.path.join(REPO, "shared")


class NvmlMemory(ctypes.Structure):
    _fields_ = [
        ("total", ctypes.c_ulonglong),
        ("free", ctypes.c_ulonglong),
        ("used", ctypes.c_ulonglong),
    ]


class Gpu:
    def __init__(self):
        self.lib = ctypes.CDLL("nvml.dll")
        rc = self.lib.nvmlInit_v2()
        if rc != 0:
            raise RuntimeError("nvmlInit_v2 failed: %s" % rc)
        self.handle = ctypes.c_void_p()
        rc = self.lib.nvmlDeviceGetHandleByIndex_v2(0, ctypes.byref(self.handle))
        if rc != 0:
            raise RuntimeError("nvmlDeviceGetHandleByIndex_v2 failed: %s" % rc)
        buf = ctypes.create_string_buffer(96)
        self.lib.nvmlDeviceGetName(self.handle, buf, 96)
        self.name = buf.value.decode("utf-8", "replace")
        self.total_mib = self.mem()[0]

    def mem(self):
        m = NvmlMemory()
        rc = self.lib.nvmlDeviceGetMemoryInfo(self.handle, ctypes.byref(m))
        if rc != 0:
            raise RuntimeError("nvmlDeviceGetMemoryInfo failed: %s" % rc)
        return m.total // 2**20, m.used // 2**20, m.free // 2**20


def iso_now():
    return dt.datetime.now().astimezone().isoformat(timespec="seconds")


def wav_seconds(path):
    try:
        with wave.open(path, "rb") as w:
            return round(w.getnframes() / float(w.getframerate()), 3)
    except Exception:
        return None


def llama_tts_running():
    try:
        out = subprocess.run(
            ["tasklist", "/FI", "IMAGENAME eq llama-tts.exe", "/FO", "CSV", "/NH"],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=10,
        ).stdout.decode("utf-8", "replace")
        return "llama-tts.exe" in out
    except Exception:
        return False


def port_open(port):
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=1):
            return True
    except OSError:
        return False


def parse_args():
    p = argparse.ArgumentParser(description="Measure llama-tts peak VRAM with a kill switch")
    p.add_argument("--model", required=True)
    p.add_argument("--mmproj", required=True)
    p.add_argument("--speaker", required=True)
    p.add_argument("--out-wav", required=True)
    p.add_argument("--text", default="制作人先生，今天也辛苦了。要一起听会儿歌吗？")
    p.add_argument("--lang", default="zh")
    p.add_argument("--ngl", type=int, default=99)
    p.add_argument("--ctx", type=int, default=None, help="optional -c value")
    p.add_argument("--batch", type=int, default=None, help="optional -b value")
    p.add_argument("--ubatch", type=int, default=None, help="optional -ub value")
    p.add_argument("--mmproj-cpu", action="store_true", help="keep the vocoder/speaker encoder on CPU (-mmdev none)")
    p.add_argument("--fit", choices=["on", "off"], default=None, help="optional --fit value")
    p.add_argument("--fit-target", type=int, default=None, help="optional --fit-target MiB margin")
    p.add_argument("--label", default="run")
    p.add_argument("--ceiling-mib", type=int, default=7200)
    p.add_argument("--interval-ms", type=int, default=20)
    p.add_argument("--timeout-s", type=float, default=180.0)
    p.add_argument("--confirm", action="store_true", help="required: I am at the machine")
    p.add_argument("--allow-no-server", action="store_true")
    p.add_argument("--dry-run", action="store_true")
    return p.parse_args()


def main():
    a = parse_args()

    if not a.confirm:
        print("REFUSING: pass --confirm after a human is physically at the machine.")
        return 2

    for path in (a.model, a.mmproj, a.speaker):
        if not os.path.isfile(path):
            print("missing file: %s" % path)
            return 2
    if not os.path.isfile(TTS_EXE):
        print("missing llama-tts.exe: %s" % TTS_EXE)
        return 2
    if llama_tts_running():
        print("another llama-tts.exe is already running; refusing to stack them")
        return 2
    if not port_open(11600) and not a.allow_no_server:
        print("llama-server :11600 is not listening; peak would not be comparable.")
        print("start it first, or pass --allow-no-server for a standalone number.")
        return 2

    os.makedirs(RESULTS, exist_ok=True)
    os.makedirs(SHARED, exist_ok=True)
    out_wav = os.path.abspath(a.out_wav)
    os.makedirs(os.path.dirname(out_wav), exist_ok=True)

    gpu = Gpu()
    base_samples = []
    for _ in range(10):
        base_samples.append(gpu.mem()[1])
        time.sleep(0.05)
    baseline = int(statistics.median(base_samples))
    baseline_max = max(base_samples)

    need = a.ceiling_mib - baseline
    print("GPU: %s  total=%d MiB  baseline=%d MiB (max %d)" % (gpu.name, gpu.total_mib, baseline, baseline_max))
    print("ceiling=%d MiB  room before kill=%d MiB" % (a.ceiling_mib, need))
    if need < 1000:
        print("REFUSING: less than 1000 MiB of headroom below the ceiling; close something first.")
        return 2

    cmd = [
        TTS_EXE,
        "-m", a.model,
        "-mm", a.mmproj,
        "-ngl", str(a.ngl),
        "-p", a.text,
        "--tts-lang", a.lang,
        "--tts-speaker-file", a.speaker,
        "-o", out_wav,
    ]
    if a.ctx is not None:
        cmd += ["-c", str(a.ctx)]
    if a.batch is not None:
        cmd += ["-b", str(a.batch)]
    if a.ubatch is not None:
        cmd += ["-ub", str(a.ubatch)]
    if a.mmproj_cpu:
        cmd += ["-mmdev", "none"]
    if a.fit is not None:
        cmd += ["--fit", a.fit]
    if a.fit_target is not None:
        cmd += ["--fit-target", str(a.fit_target)]

    print("cmd: %s" % " ".join('"%s"' % c if " " in c else c for c in cmd))
    if a.dry_run:
        print("DRY RUN: not starting llama-tts")
        return 0

    log_path = os.path.join(RESULTS, "tts-%s.log" % a.label)
    csv_path = os.path.join(RESULTS, "tts-%s.samples.csv" % a.label)
    json_path = os.path.join(RESULTS, "tts-%s.json" % a.label)
    logf = open(log_path, "wb")
    csvf = open(csv_path, "w", newline="", encoding="ascii")
    writer = csv.writer(csvf)
    writer.writerow(["t_ms", "used_mib", "free_mib"])

    p = None
    aborted = None
    peak = baseline
    peak_at = 0.0
    over = 0
    t0 = time.perf_counter()
    last_heartbeat = 0.0
    started = iso_now()
    try:
        p = subprocess.Popen(
            cmd,
            cwd=TTS_CWD,
            stdout=logf,
            stderr=subprocess.STDOUT,
            creationflags=0x08000000,  # CREATE_NO_WINDOW
        )
        while True:
            total, used, free = gpu.mem()
            t = time.perf_counter() - t0
            writer.writerow(["%.0f" % (t * 1000), used, free])
            csvf.flush()
            if used > peak:
                peak = used
                peak_at = t
            if used >= a.ceiling_mib:
                over += 1
            else:
                over = 0
            if over >= 2:
                aborted = "ceiling"
                break
            if used >= a.ceiling_mib + 250:
                aborted = "hard-ceiling"
                break
            if t >= a.timeout_s:
                aborted = "timeout"
                break
            if p.poll() is not None:
                break
            if t - last_heartbeat >= 2.0:
                last_heartbeat = t
                print("t=%5.1fs used=%d peak=%d%s" % (t, used, peak, "  OVER" if over else ""))
            time.sleep(a.interval_ms / 1000.0)
        duration = time.perf_counter() - t0
    finally:
        if p is not None and p.poll() is None:
            print("KILLING llama-tts (pid %d), reason=%s" % (p.pid, aborted))
            p.kill()
            try:
                p.wait(timeout=10)
            except subprocess.TimeoutExpired:
                subprocess.run(["taskkill", "/F", "/T", "/PID", str(p.pid)],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        logf.close()
        csvf.close()

    rc = p.returncode if p is not None else None
    time.sleep(0.5)
    after = gpu.mem()[1]

    result = {
        "label": a.label,
        "started_at": started,
        "gpu": gpu.name,
        "total_mib": gpu.total_mib,
        "baseline_mib": baseline,
        "baseline_max_mib": baseline_max,
        "ceiling_mib": a.ceiling_mib,
        "peak_mib": peak,
        "peak_at_s": round(peak_at, 3),
        "delta_mib": peak - baseline,
        "peak_at_4507_baseline_mib": peak - baseline + 4507,
        "exit_code": rc,
        "aborted": aborted,
        "duration_s": round(duration, 3),
        "used_after_mib": after,
        "model": a.model,
        "mmproj": a.mmproj,
        "ctx": a.ctx,
        "ngl": a.ngl,
        "lang": a.lang,
        "text": a.text,
        "speaker": a.speaker,
        "out_wav": out_wav,
        "wav_bytes": os.path.getsize(out_wav) if os.path.isfile(out_wav) else 0,
        "wav_seconds": wav_seconds(out_wav),
        "cmd": cmd,
        "csv": csv_path,
        "log": log_path,
    }
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    print("")
    print("RESULT peak=%d MiB (baseline %d, delta %d)  normalized@4507=%d MiB"
          % (peak, baseline, peak - baseline, peak - baseline + 4507))
    print("        exit=%s aborted=%s duration=%.1fs wav=%s s"
          % (rc, aborted, duration, result["wav_seconds"]))
    print("        json=%s" % json_path)

    if aborted:
        return 3
    if rc != 0:
        return 4
    return 0


if __name__ == "__main__":
    sys.exit(main())
