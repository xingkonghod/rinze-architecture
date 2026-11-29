@echo off
REM Start brain. All env vars live here.
REM Values are measured, not guesses: see docs\REFACTOR-CHECKLIST.md section 8.
set RINZE_MODEL=qwen3-vl:4b-instruct-q4_K_M
set RINZE_VISION_MODEL=qwen3-vl:4b-instruct-q4_K_M
set RINZE_ROUTE=auto
set RINZE_KEEP_ALIVE=5m
set RINZE_NUM_CTX=4096
set RINZE_NUM_GPU=28

cd /d %USERPROFILE%\desktop-rinze
start "" /b node brain.js > "%TEMP%\brain-run.log" 2>&1
