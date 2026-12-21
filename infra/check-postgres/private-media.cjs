'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const { isIPv4 } = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { parseEnv } = require('node:util');

const rate = 48000;
const frameSamples = 480;
const frequency = 1000;
let stage = 'check disposable rehearsal settings';

function containsTone(samples) {
  let power = 0;
  let sine = 0;
  let cosine = 0;
  for (let i = 0; i < samples.length; i++) {
    const phase = 2 * Math.PI * frequency * i / rate;
    power += samples[i] ** 2;
    sine += samples[i] * Math.sin(phase);
    cosine += samples[i] * Math.cos(phase);
  }
  return power > samples.length * 1000 ** 2
    && 2 * (sine ** 2 + cosine ** 2) > 0.65 * samples.length * power;
}

function privateMediaProblem(stats, address, sending) {
  const entries = stats.map(report => report.stats);
  const values = type => entries.filter(entry => entry.case === type).map(entry => entry.value);
  const rtp = sending ? values('outboundRtp') : values('inboundRtp');
  const audio = rtp.find(report => report.stream?.kind === 'audio');
  if (!audio) return 'audio report missing';
  const packets = sending ? audio.sent?.packetsSent : audio.received?.packetsReceived;
  if (!(packets >= 10)) return 'insufficient audio packets';
  if (!audio.stream.transportId) return 'audio transport identifier missing';
  const transport = values('transport').find(entry => entry.rtc?.id === audio.stream.transportId);
  if (!transport) return 'audio transport report missing';
  const pairId = transport.transport?.selectedCandidatePairId;
  if (!pairId) return 'selected pair identifier missing';
  const pair = values('candidatePair').find(entry => entry.rtc?.id === pairId);
  if (!pair) return 'selected pair report missing';
  const remoteId = pair.candidatePair?.remoteCandidateId;
  if (!remoteId) return 'remote candidate identifier missing';
  const remote = values('remoteCandidate').find(entry => entry.rtc?.id === remoteId)?.candidate;
  if (!remote) return 'remote candidate report missing';
  if (!remote.address) return 'remote address missing';
  if (remote.address !== address) return 'remote address differs';
  if (remote.protocol !== 'udp') return 'remote protocol differs';
  if (remote.port !== 7882) return 'remote port differs';
  return null;
}

async function main() {
  assert.equal(process.platform, 'linux');
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.match(process.env.COMPOSE_PROJECT_NAME, /^fleet-rehearsal-\d+-\d+$/);
  const bundle = path.join(fs.realpathSync(process.env.RUNNER_TEMP), 'fleet-rehearsal');
  assert.equal(fs.realpathSync(process.cwd()), bundle);
  const settings = parseEnv(fs.readFileSync('.env', 'utf8'));
  assert.equal(settings.LIVEKIT_URL, 'wss://voice.example.invalid');
  assert.ok(!settings.TUNNEL_TOKEN && !settings.COMPOSE_PROFILES && !process.env.COMPOSE_PROFILES);
  const address = settings.FLEET_LAN_IP;
  assert.ok(isIPv4(address) && !address.startsWith('127.') && address !== '0.0.0.0');
  assert.ok(settings.LIVEKIT_API_KEY && settings.LIVEKIT_API_SECRET);

  stage = 'load packaged LiveKit SDKs';
  const fromControl = createRequire(path.join(bundle, 'runner/dist/main.js'));
  const fromVoice = createRequire(fromControl.resolve('@fleet/voice'));
  const { AccessToken } = fromControl('livekit-server-sdk');
  const {
    AudioFrame, AudioSource, AudioStream, LocalAudioTrack, RemoteAudioTrack, Room, RoomEvent,
    TrackPublishOptions, dispose,
  } = fromVoice('@livekit/rtc-node');

  const publisher = new Room();
  const subscriber = new Room();
  const room = 'media-rehearsal-' + randomUUID();
  const signaling = 'ws://' + address + ':7880';
  async function token(identity, canPublish) {
    const credential = new AccessToken(settings.LIVEKIT_API_KEY, settings.LIVEKIT_API_SECRET, {
      identity, ttl: '1m',
    });
    credential.addGrant({ roomJoin: true, room, canPublish, canSubscribe: !canPublish, canPublishData: false });
    return credential.toJwt();
  }

  let reader;
  let decode;
  let matchedFrames = 0;
  let decodeFailed = false;
  const source = new AudioSource(rate, 1, 100);
  const track = LocalAudioTrack.createAudioTrack('synthetic-tone', source);
  subscriber.on(RoomEvent.TrackSubscribed, (remote, _publication, participant) => {
    if (reader || participant.identity !== 'media-publisher' || !(remote instanceof RemoteAudioTrack)) return;
    reader = new AudioStream(remote, rate, 1).getReader();
    decode = (async () => {
      while (matchedFrames < 10) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.sampleRate === rate && value.channels === 1 && containsTone(value.data)) matchedFrames++;
      }
    })().catch(() => { decodeFailed = true; });
  });

  try {
    stage = 'connect two participants through published LAN signaling';
    await subscriber.connect(signaling, await token('media-subscriber', false), { autoSubscribe: true });
    await publisher.connect(signaling, await token('media-publisher', true), { autoSubscribe: false });

    stage = 'publish and decode synthetic WebRTC audio';
    await publisher.localParticipant.publishTrack(track, new TrackPublishOptions());
    const samples = Int16Array.from({ length: frameSamples }, (_, index) =>
      Math.round(10000 * Math.sin(2 * Math.PI * frequency * index / rate)));
    const frame = new AudioFrame(samples, rate, 1, frameSamples);
    const started = performance.now();
    const deadline = started + 10000;
    while (performance.now() < deadline && (matchedFrames < 10 || performance.now() - started < 500) && !decodeFailed) {
      await source.captureFrame(frame);
      await delay(10);
    }
    assert.ok(matchedFrames >= 10 && !decodeFailed);

    stage = 'verify selected publisher and subscriber ICE paths';
    const [sent, received] = await Promise.all([publisher.getRtcStats(), subscriber.getRtcStats()]);
    stage = 'verify publisher private ICE path';
    const publisherProblem = privateMediaProblem(sent.publisherStats, address, true);
    if (publisherProblem) {
      stage += ' ' + publisherProblem;
      throw Error(stage);
    }
    stage = 'verify subscriber private ICE path';
    // With a shared peer connection the SDK reports inbound tracks with publisher stats.
    let subscriberProblem = privateMediaProblem(received.subscriberStats, address, false);
    if (subscriberProblem === 'audio report missing') {
      subscriberProblem = privateMediaProblem(received.publisherStats, address, false);
    }
    if (subscriberProblem) {
      stage += ' ' + subscriberProblem;
      throw Error(stage);
    }
  } finally {
    await reader?.cancel().catch(() => {});
    await decode;
    await Promise.allSettled([publisher.disconnect(), subscriber.disconnect()]);
    await track.close();
    await dispose();
  }
}

main().then(() => {
  console.log('Synthetic audio crossed the installed LiveKit service using its private LAN UDP media port.');
}).catch(() => {
  console.error('Private media rehearsal failed: ' + stage);
  process.exitCode = 1;
});
