"""Private warm Kokoro server. No request text, audio, or transcripts are logged."""
import hashlib
import io
import json
import os
import re
import threading
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

RATE = 24000
MAX_BODY = 4096
MAX_AUDIO = 1572864
SYNTHESIS_TIMEOUT = 25
# Only these nonprivate, fixed phrases may be retained in memory.
STOCK_PHRASES = ('Listening.', 'No pending updates.', 'Routine updates paused for fifteen minutes.', 'Say check status or take a note.')
FILES = {
    'config.json': '5abb01e2403b072bf03d04fde160443e209d7a0dad49a423be15196b9b43c17f',
    'kokoro-v1_0.pth': '496dba118d1a58f5f3db2efc88dbdc216e0483fc89fe6e47ee1f2c53f18ad1e4',
    'af_heart.pt': '0ab5709b8ffab19bfd849cd11d98f75b60af7733253ad0d67b12382a102cb4ff',
}


def verify_models(root):
    paths = {}
    for name, expected in FILES.items():
        path = Path(root) / name
        digest = hashlib.sha256()
        with path.open('rb') as stream:
            for part in iter(lambda: stream.read(1024 * 1024), b''):
                digest.update(part)
        if digest.hexdigest() != expected:
            raise ValueError('Model verification failed')
        paths[name] = str(path)
    return paths


class Engine:
    def __init__(self, root):
        os.environ['HF_HUB_OFFLINE'] = '1'
        os.environ['TRANSFORMERS_OFFLINE'] = '1'
        os.environ['CUDA_VISIBLE_DEVICES'] = ''
        paths = verify_models(root)
        import torch
        from loguru import logger
        logger.remove()
        import spacy
        if not spacy.util.is_package('en_core_web_sm'):
            raise RuntimeError('Offline English tokenizer unavailable')
        from kokoro import KModel, KPipeline
        torch.set_num_threads(max(1, min(8, int(os.environ.get('FLEET_KOKORO_THREADS', '4')))))
        model = KModel(repo_id='hexgrad/Kokoro-82M', config=paths['config.json'], model=paths['kokoro-v1_0.pth']).to('cpu').eval()
        self.pipeline = KPipeline(lang_code='a', repo_id='hexgrad/Kokoro-82M', model=model)
        self.voice = self.pipeline.load_voice(paths['af_heart.pt'])
        self.cache = {text: self._render(text) for text in STOCK_PHRASES}

    def synthesize(self, text):
        if text in self.cache:
            return self.cache[text]
        return self._render(text)

    def _render(self, text):
        import numpy as np
        chunks = []
        size = 0
        for result in self.pipeline(text, voice=self.voice):
            samples = result.audio.detach().cpu().numpy()
            if not np.isfinite(samples).all():
                raise ValueError('Invalid audio')
            samples = (np.clip(samples, -1, 1) * 32767).astype('<i2').tobytes()
            size += len(samples)
            if size + 44 > MAX_AUDIO:
                raise ValueError('Audio too large')
            chunks.append(samples)
        if not size:
            raise ValueError('Empty audio')
        out = io.BytesIO()
        with wave.open(out, 'wb') as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(RATE)
            wav.writeframes(b''.join(chunks))
        return out.getvalue()


def handler(engine):
    lock = threading.Lock()
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass
        def setup(self):
            super().setup()
            self.connection.settimeout(5)
        def reply(self, status, payload, content_type='application/json'):
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            try:
                self.wfile.write(payload)
            except (BrokenPipeError, ConnectionResetError, TimeoutError):
                pass
        def do_GET(self):
            if self.path == '/health':
                self.reply(200, b'{"ready":true}')
            else:
                self.reply(404, b'{}')
        def do_POST(self):
            if self.path != '/synthesize':
                return self.reply(404, b'{}')
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if self.headers.get_content_type() != 'application/json' or length < 1 or length > MAX_BODY or self.headers.get('Transfer-Encoding'):
                    return self.reply(400, b'{}')
                data = json.loads(self.rfile.read(length).decode('utf-8'))
                if not isinstance(data, dict) or set(data) != {'text'} or not isinstance(data['text'], str) or not data['text'].strip() or len(data['text']) > 500 or re.search(r'[\x00-\x1f\x7f]', data['text']):
                    return self.reply(400, b'{}')
            except (ValueError, UnicodeError, TimeoutError):
                return self.reply(400, b'{}')
            if not lock.acquire(blocking=False):
                return self.reply(503, b'{}')
            done = threading.Event()
            outcome = {}
            def work():
                try:
                    outcome['audio'] = engine.synthesize(data['text'])
                except Exception:
                    outcome['error'] = True
                finally:
                    lock.release()
                    done.set()
            threading.Thread(target=work, daemon=True).start()
            if not done.wait(SYNTHESIS_TIMEOUT):
                return self.reply(504, b'{}')
            audio = outcome.get('audio')
            if outcome.get('error') or not isinstance(audio, bytes) or len(audio) > MAX_AUDIO:
                return self.reply(503, b'{}')
            self.reply(200, audio, 'audio/wav')

    return Handler


def main():
    # Native and dependency output is discarded: requests and audio never enter logs.
    null = os.open(os.devnull, os.O_WRONLY)
    os.dup2(null, 1)
    os.dup2(null, 2)
    os.close(null)
    engine = Engine(os.environ.get('FLEET_KOKORO_MODEL_DIR', '/models'))
    server = ThreadingHTTPServer(('127.0.0.1', 8880), handler(engine))
    server.daemon_threads = True
    server.serve_forever()


if __name__ == '__main__':
    main()
