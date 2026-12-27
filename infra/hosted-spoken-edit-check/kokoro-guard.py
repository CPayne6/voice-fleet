#!/usr/bin/env python3
"""Private test guard: stop only our local Kokoro child when stdin closes or deadline expires."""
import os
import select
import subprocess
import sys
import time

if len(sys.argv) not in (2, 3) or not os.path.isabs(sys.argv[1]):
    raise SystemExit(2)
lifetime = int(sys.argv[2]) if len(sys.argv) == 3 else 180
if not 1 <= lifetime <= 1200:
    raise SystemExit(2)
child = subprocess.Popen([sys.executable, '-I', sys.argv[1]], stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    deadline = time.monotonic() + lifetime
    while child.poll() is None and time.monotonic() < deadline:
        readable, _, _ = select.select([sys.stdin.buffer], [], [], 0.5)
        if readable and not sys.stdin.buffer.read(1):
            break
finally:
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=8)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
