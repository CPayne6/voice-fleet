'use strict';

// Executed in the installed control container, with its own disposable voice room.
// The existing media rehearsal independently verifies the external UDP path.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { setTimeout: delay } = require('node:timers/promises');

let stage = 'validate isolated fixture';
async function main() {
  assert.equal(process.platform, 'linux');
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.match(process.env.COMPOSE_PROJECT_NAME, /^fleet-rehearsal-\d+-\d+$/);
  assert.equal(process.env.CF_ACCESS_OWNER, 'rehearsal@example.invalid');
  assert.equal(process.env.LIVEKIT_URL, 'wss://voice.example.invalid');
  assert.equal(process.env.LIVEKIT_INTERNAL_URL, 'ws://livekit:7880');
  assert.equal(process.env.PGHOST, 'db');
  assert.equal(process.env.FLEET_LOCAL_STT, '1');
  assert.ok(!process.env.TUNNEL_TOKEN);

  const pcm = readFileSync('/tmp/turn.pcm');
  assert.ok(pcm.length >= 32000 && pcm.length <= 320000 && pcm.length % 2 === 0);
  stage = 'load packaged voice and store';
  const control = createRequire('/app/dist/main.js');
  const rtc = createRequire(control.resolve('@fleet/voice'))('@livekit/rtc-node');
  const { JobStore } = control('./jobs');
  const { VoiceRoom } = control('./voice-room');
  const pool = new (control('pg').Pool)();
  const store = new JobStore(pool);
  const phone = new rtc.Room();
  const server = new VoiceRoom(store, () => {});
  const source = new rtc.AudioSource(16000, 1, 100);
  const track = rtc.LocalAudioTrack.createAudioTrack('generated-speech', source);
  const replies = [];
  phone.on(rtc.RoomEvent.DataReceived, (bytes, peer) => {
    if (peer?.identity === 'voice-agent') replies.push(JSON.parse(Buffer.from(bytes).toString()));
  });

  // Count real inference calls without substituting any audio, text or results.
  const request = global.fetch;
  let requests = 0;
  let recognition = 'no speech inference';
  global.fetch = async (...args) => {
    if (args[0] !== 'http://127.0.0.1:8080/inference') return request(...args);
    requests++;
    const response = await request(...args);
    recognition = 'unavailable inference';
    if (response.ok) {
      const text = String((await response.clone().json()).text ?? '').trim();
      recognition = !/^fleet\b/i.test(text) ? 'wake phrase mismatch'
        : !/\b(?:queue|cue|q) project atlas\b/i.test(text) ? 'project phrase mismatch'
        : 'matching project phrase';
    }
    return response;
  };
  try {
    stage = 'verify stopped fixture runner';
    assert.deepEqual(await store.runners(), []);
    const baseline = await store.list();
    assert.equal(baseline.length, 2);
    assert.ok(baseline.every(job => job.status === 'completed'));

    stage = 'connect packaged voice room';
    const { token } = await server.issue(Date.now() + 90000);
    await phone.connect(process.env.LIVEKIT_INTERNAL_URL, token, { autoSubscribe: false });
    await phone.localParticipant.publishTrack(track, new rtc.TrackPublishOptions());
    await delay(1000);

    stage = 'stream generated speech followed by silence';
    // A 20 ms frame at 16 kHz is 320 mono samples. Send two seconds of
    // actual silent frames, beyond the maximum previous auto-submit delay.
    for (let i = 0; i < pcm.length + 100 * 640; i += 640) {
      const frame = new Int16Array(320);
      if (i < pcm.length) pcm.copy(Buffer.from(frame.buffer), 0, i, i + 640);
      await source.captureFrame(new rtc.AudioFrame(frame, 16000, 1, 320));
    }
    await source.waitForPlayout();
    await delay(500);
    stage = 'verify no inference reply or job before Send';
    assert.deepEqual(await store.list(), baseline);
    assert.equal(requests, 0);
    assert.equal(replies.length, 0);

    stage = 'submit explicit Send and retry the same sequence';
    const send = () => phone.localParticipant.publishData(Buffer.from('commit:1'), { reliable: true });
    await send();
    await send();
    const deadline = Date.now() + 35000;
    while (!replies.length && Date.now() < deadline) await delay(50);
    stage = 'verify inference count';
    if (requests === 1) stage = 'verify reply for ' + recognition;
    assert.equal(requests, 1);
    assert.equal(replies.length, 1);
    assert.equal(replies[0].type, 'response');
    assert.match(replies[0].text, /^Task \d+ queued for atlas\./);

    // Retry once more after acknowledgement with the same sequence.
    await send();
    await delay(1500);
    stage = 'verify exactly one matching queue entry';
    const jobs = await store.list();
    assert.equal(jobs.length, baseline.length + 1);
    const queued = jobs.filter(job => job.status === 'queued');
    assert.equal(queued.length, 1);
    assert.equal(queued[0].project, 'atlas');
    assert.match(queued[0].goal, /log[ -]?in form/i);
    assert.ok(replies[0].text.startsWith('Task ' + queued[0].taskNumber + ' queued for atlas.'));
    assert.equal(requests, 1);
    assert.equal(replies.length, 1);
  } finally {
    global.fetch = request;
    await phone.disconnect();
    await track.close();
    await server.close();
    await pool.end();
    await rtc.dispose();
  }
}

main().then(() => {
  console.log('Generated speech waited through silence and queued once after explicit Send.');
}).catch(() => {
  console.error('Manual voice rehearsal failed: ' + stage);
  process.exitCode = 1;
});
