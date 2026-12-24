"""Measure five fixed nonprivate warm speech requests, without persisting audio."""
import io
import json
import os
import socket
import subprocess
import sys
import time
import urllib.request
import wave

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
            with urllib.request.urlopen('http://127.0.0.1:8880/health', timeout=1) as response:
                if json.load(response).get('ready') is True:
                    break
        except (OSError, ValueError):
            time.sleep(.25)
    else:
        raise RuntimeError('Model startup timed out')
    # Deliberately absent from the fixed cache, and contains no private data.
    body = json.dumps({'text': 'Session notes on paired is running. Response: zero notes saved locally.'}).encode()
    for number in range(1, 6):
        request = urllib.request.Request('http://127.0.0.1:8880/synthesize', data=body, headers={'Content-Type': 'application/json'})
        started = time.monotonic()
        with urllib.request.urlopen(request, timeout=30) as response:
            first = time.monotonic()
            audio = response.read(1572865)
            assert response.headers.get_content_type() == 'audio/wav' and len(audio) <= 1572864
        with wave.open(io.BytesIO(audio), 'rb') as wav:
            assert (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) == (1, 2, 24000)
            duration = wav.getnframes() / 24000
        print('turn', number, 'first_byte_ms', round((first-started)*1000), 'complete_ms', round((time.monotonic()-started)*1000), 'audio_seconds', round(duration, 3), flush=True)
finally:
    child.terminate()
    try:
        child.wait(timeout=5)
    except subprocess.TimeoutExpired:
        child.kill()
        child.wait()
