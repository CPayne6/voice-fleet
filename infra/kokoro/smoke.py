"""Offline local-only contract and latency check with fixed nonprivate phrases."""
import io
import json
import os
import subprocess
import socket
import sys
import time
import urllib.request
import wave

base = 'http://127.0.0.1:8880'
if 'FLEET_KOKORO_MODEL_DIR' not in os.environ:
    raise SystemExit('Set FLEET_KOKORO_MODEL_DIR to verified local models')
with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
    probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    probe.bind(('127.0.0.1', 8880))
child = subprocess.Popen([sys.executable, '-I', os.path.join(os.path.dirname(__file__), 'server.py')], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        if child.poll() is not None:
            raise RuntimeError('Model initialization failed')
        try:
            with urllib.request.urlopen(base + '/health', timeout=1) as response:
                if json.load(response).get('ready') is True:
                    break
        except (OSError, ValueError):
            time.sleep(.25)
    else:
        raise RuntimeError('Model startup timed out')
    for label, text in [('cached', 'Listening.'), ('short', 'Your task is finished.'), ('long', 'Your requested update has been completed. The repository check passed, and the changes are ready for your review.')]:
        body = json.dumps({'text': text}).encode()
        request = urllib.request.Request(base + '/synthesize', data=body, headers={'Content-Type': 'application/json'})
        started = time.monotonic()
        with urllib.request.urlopen(request, timeout=30) as response:
            payload = response.read(1572865)
            assert response.headers.get_content_type() == 'audio/wav' and len(payload) <= 1572864
        with wave.open(io.BytesIO(payload), 'rb') as wav:
            assert (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) == (1, 2, 24000)
            duration = wav.getnframes() / 24000
        print(label, 'seconds', round(time.monotonic() - started, 4), 'audio_seconds', round(duration, 3), flush=True)
finally:
    child.terminate()
    try:
        child.wait(timeout=5)
    except subprocess.TimeoutExpired:
        child.kill()
        child.wait()
