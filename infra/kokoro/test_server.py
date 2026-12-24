import http.client
import importlib.util
import json
import pathlib
import threading
import time
import unittest
from http.server import ThreadingHTTPServer

spec = importlib.util.spec_from_file_location('fleet_kokoro', pathlib.Path(__file__).with_name('server.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

class Fake:
    def __init__(self):
        self.started = threading.Event()
        self.release = threading.Event()
    def synthesize(self, text):
        self.started.set()
        if text == 'hold':
            self.release.wait(3)
        return b'RIFF-fixture'

class Tests(unittest.TestCase):
    def setUp(self):
        self.engine = Fake()
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), module.handler(self.engine))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
    def tearDown(self):
        self.engine.release.set()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
    def request(self, method, path, data=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=5)
        try:
            connection.request(method, path, None if data is None else json.dumps(data), {'Content-Type': 'application/json'})
            result = connection.getresponse()
            return result.status, result.read()
        finally:
            connection.close()
    def test_contract(self):
        self.assertEqual(self.request('GET', '/health')[0], 200)
        self.assertEqual(self.request('POST', '/synthesize', {'text': 'hello'})[0], 200)
        for body in ({'text': ''}, {'text': 'x' * 501}, {'text': 'x', 'voice': 'other'}, {'text': 'x\ny'}):
            self.assertEqual(self.request('POST', '/synthesize', body)[0], 400)
        self.assertEqual(self.request('POST', '/other', {'text': 'hello'})[0], 404)
    def test_single_flight(self):
        worker = threading.Thread(target=lambda: self.request('POST', '/synthesize', {'text': 'hold'}))
        worker.start()
        self.assertTrue(self.engine.started.wait(2))
        self.assertEqual(self.request('POST', '/synthesize', {'text': 'second'})[0], 503)
        self.engine.release.set()
        worker.join(3)
        self.assertFalse(worker.is_alive())
    def test_timeout_keeps_busy_until_worker_finishes(self):
        previous = module.SYNTHESIS_TIMEOUT
        module.SYNTHESIS_TIMEOUT = .05
        try:
            self.assertEqual(self.request('POST', '/synthesize', {'text': 'hold'})[0], 504)
            self.assertEqual(self.request('POST', '/synthesize', {'text': 'second'})[0], 503)
            self.engine.release.set()
            for _ in range(50):
                if self.request('POST', '/synthesize', {'text': 'second'})[0] == 200:
                    break
                time.sleep(.01)
            else:
                self.fail('engine remained busy')
        finally:
            module.SYNTHESIS_TIMEOUT = previous
    def test_only_fixed_cache(self):
        engine = module.Engine.__new__(module.Engine)
        engine.cache = {'Listening.': b'cached'}
        calls = []
        engine._render = lambda value: calls.append(value) or b'new'
        self.assertEqual(engine.synthesize('Listening.'), b'cached')
        self.assertEqual(engine.synthesize('private text'), b'new')
        self.assertEqual(calls, ['private text'])
        self.assertNotIn('private text', engine.cache)

if __name__ == '__main__':
    unittest.main()
