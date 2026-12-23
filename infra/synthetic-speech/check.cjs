// Optional Windows-only offline test. No sound device, microphone or server is used.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { VoiceRoom } = require('../../apps/control/dist/voice-room.js');
const { handleTranscript } = require('../../apps/voice/dist/commands.js');

const cli = process.env.FLEET_WHISPER_CLI;
const model = process.env.FLEET_WHISPER_MODEL;
if (process.platform !== 'win32' || !cli || !model || !fs.existsSync(cli) || !fs.existsSync(model)) {
  throw Error('Windows and existing FLEET_WHISPER_CLI and FLEET_WHISPER_MODEL files are required');
}
for (const [file, expected] of [[cli, '5d6dfed3346283b7deda6059540903c9fcffb438bdb9691dbbef8703215e74ab'], [model, 'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002']]) {
  const actual = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (actual !== expected) throw Error('Whisper CLI or model hash differs from the verified fixture');
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-synthetic-speech-'));
function run(exe, args) {
  const result = spawnSync(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 120000 });
  if (result.error || result.status !== 0) throw Error(`${path.basename(exe)} failed: ${result.error || result.stderr}`);
}
(async () => {
  try {
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'synthesize.ps1'), '-OutputDirectory', tmp]);
    const heard = [];
    for (let i = 0; i < 5; i++) {
      const prefix = path.join(tmp, `result-${i}`);
      run(cli, ['-m', model, '-f', path.join(tmp, `${i}.wav`), '-l', 'en', '-otxt', '-of', prefix, '-np']);
      heard.push(fs.readFileSync(`${prefix}.txt`, 'utf8').trim());
      console.log(`${i}: ${heard[i]}`);
    }
    const sends = [];
    const connector = {
      async listSessions() { return [{ id: 'notes-id', name: 'notes', canFollowUp: true }]; },
      async inspectProgress(id) { return { sessionId: id, state: 'running', canFollowUp: true }; },
      async sendFollowUp(id, input) { sends.push({ id, message: input.message }); return { sessionId: id, idempotencyKey: input.idempotencyKey }; }
    };
    const room = new VoiceRoom({}, () => {}, false, undefined, new Map(), undefined, async key => key === 'paired' ? connector : undefined);
    let interrupted = 0;
    const control = { status: async () => { throw Error('unexpected status'); }, queue: async () => { throw Error('unexpected queue'); }, ...room.connectorVoiceControls(), updates: mode => mode };
    const call = text => handleTranscript(Buffer.from(JSON.stringify({ type: 'transcript', text })), control, async () => { interrupted++; });
    assert.equal(await call(heard[0]), 'Instruction accepted for notes on paired.');
    assert.deepEqual(sends, [{ id: 'notes-id', message: 'remember the login form.' }]);
    assert.equal(await call(heard[1]), 'Session notes on paired is running.');
    assert.equal(await call(heard[2]), null);
    assert.equal(interrupted, 1);
    assert.equal(await call(heard[3]), 'digest');
    assert.equal(await call(heard[4]), 'No session named other on paired.');
    assert.equal(sends.length, 1);
    console.log('Offline synthetic speech and paired routing checks passed.');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
