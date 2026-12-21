import { Room, RoomEvent, AudioStream, RemoteAudioTrack } from '@livekit/rtc-node';
import { WakeGate } from '@fleet/core';
import { Segmenter, speechQuietMs, transcribe, TurnTranscription } from './audio';
import { handleTranscript, localControl, type ControlTransport } from './commands';

export function dataUpdate(payload: Uint8Array, identity: string | undefined, authorized: (identity: string) => boolean, control: ControlTransport): { identity: string; text: string } | null {
  if (!identity?.startsWith('phone-') || !authorized(identity) || payload.byteLength !== 6 || !control.updates) return null;
  const action = new TextDecoder().decode(payload);
  if (action !== 'snooze' && action !== 'digest') return null;
  return { identity, text: control.updates(action) };
}
// Share a short-lived synthetic probe across repeated ready packets. It never
// contains microphone audio and uses the same loopback inference endpoint.
export function readinessProbe(enabled: boolean, probe: () => Promise<unknown> = () => transcribe(new Int16Array(16000), fetch, 5000)) {
  let pending: Promise<boolean> | undefined;
  let lastSuccess = 0;
  let lastFailure = 0;
  return (): Promise<boolean> => {
    if (!enabled) return Promise.resolve(true);
    if (lastSuccess && Date.now() - lastSuccess < 2000) return Promise.resolve(true);
    if (lastFailure && Date.now() - lastFailure < 2000) return Promise.resolve(false);
    if (!pending) pending = probe().then(() => { lastSuccess = Date.now(); return true; }, () => { lastFailure = Date.now(); return false; }).finally(() => { pending = undefined; });
    return pending;
  };
}
export async function replyIfCurrent(identity: string, active: () => boolean, authorized: (identity: string) => boolean, send: () => Promise<unknown>) {
  if (active() && authorized(identity)) await send();
}
export async function joinVoice(url: string, token: string, control: ControlTransport, authorized:(identity:string)=>boolean = ()=>true) {
  const trace = (stage:string) => { if (process.env.FLEET_AUDIO_DEBUG === '1') console.info('Voice:',stage); };
  const room = new Room();
  const commit = new Map<string, () => void>();
  const ready = readinessProbe(process.env.FLEET_LOCAL_STT === '1');
  const lastReadyFailure = new Map<string, number>();
  room.on(RoomEvent.DataReceived, (payload, participant) => {
    if (!participant?.identity?.startsWith('phone-') || !authorized(participant.identity) || payload.byteLength !== 6) return;
    const action = new TextDecoder().decode(payload);
    trace('control packet');
    if (action === 'ready?') {
      const identity = participant.identity;
      const current = () => room.remoteParticipants.get(identity) === participant;
      void ready().then(ok => replyIfCurrent(identity, current, authorized, async () => {
        if (!ok && Date.now() - (lastReadyFailure.get(identity) ?? 0) < 5000) return;
        if (!ok) lastReadyFailure.set(identity, Date.now()); else lastReadyFailure.delete(identity);
        await room.localParticipant?.publishData(new TextEncoder().encode(JSON.stringify(ok
          ? {type:'ready'} : {type:'response',text:'Local speech recognition is unavailable. Check the server and try again.'})),
          {reliable:true,destination_identities:[identity]});
      })).catch(()=>{});
    }
    if (action === 'commit') commit.get(participant.identity)?.();
    const update = dataUpdate(payload, participant.identity, authorized, control);
    if (update) {
      void room.localParticipant?.publishData(new TextEncoder().encode(JSON.stringify({type:'response',text:update.text})),
        {reliable:true,destination_identities:[update.identity]}).catch(()=>{});
    }
  });
  if (process.env.FLEET_LOCAL_STT === '1') {
    room.on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
      if (!(track instanceof RemoteAudioTrack) || !participant.identity.startsWith('phone-') || !authorized(participant.identity)) return;
      trace('audio subscribed');
      const identity = participant.identity;
      void (async () => {
        const stream = new AudioStream(track, 16000, 1);
        const manual = identity.startsWith('phone-tap-');
        const transcription = new TurnTranscription();
        const gate = new WakeGate();
        let pending = 0;
        let queue = Promise.resolve();
        // Overflow invalidates earlier pending wake signals before another turn can start.
        let turnEpoch = 0;
        const early = process.env.FLEET_EARLY_STT !== '0';
        const segmenter = new Segmenter(manual, audio => {
          transcription.preview(early && !pending ? audio : null);
        }, speechQuietMs(process.env.FLEET_SPEECH_QUIET_MS));
        const submit = (segment: Int16Array | null) => {
          if (!segment) return;
          if (!segment.length) {
            transcription.preview(null);
            turnEpoch++;
            gate.reset();
            const text = manual
              ? 'That turn exceeded one minute. Please repeat it in shorter parts.'
              : 'That turn exceeded ten seconds. Please repeat it in shorter parts.';
            void replyIfCurrent(identity, () => commit.get(identity) === flush, authorized, async () => {
              await room.localParticipant?.publishData(new TextEncoder().encode(JSON.stringify({type:'response',text})),
                {reliable:true,destination_identities:[identity]});
            }).catch(()=>{});
            return;
          }
          if (pending >= 3) { transcription.preview(null); return; }
          const completeTurn = transcription.commit(segment);
          const epoch = turnEpoch;
          const current = () => commit.get(identity) === flush && epoch === turnEpoch && authorized(identity);
          trace('audio buffered');
          pending++;
          queue = queue.then(async () => {
            try {
              if (!current()) return;
              let text: string;
              try { text = await completeTurn(); }
              catch {
                if (!current()) return;
                gate.reset();
                await replyIfCurrent(identity, current, authorized, async () => {
                  await room.localParticipant?.publishData(new TextEncoder().encode(JSON.stringify({type:'response',text:'Local speech recognition is unavailable. Check the server and try again.'})),
                    {reliable:true,destination_identities:[identity]});
                }).catch(()=>{});
                return;
              }
              trace('transcribed');
              if (!current()) return;
              const command = gate.receive(text, process.env.FLEET_WAKE_PHRASE || 'Fleet');
              if (command === null) return;
              trace('wake phrase matched');
              const response = command === '' ? 'Listening.' : await handleTranscript(
                new TextEncoder().encode(JSON.stringify({ type: 'transcript', text: command })), control,
                async () => {
                  if (!current()) return;
                  await room.localParticipant?.publishData(new TextEncoder().encode(JSON.stringify({ type: 'interrupt' })),
                    { reliable: true, destination_identities: [identity] });
                });
              if (response !== null && current()) await room.localParticipant?.publishData(new TextEncoder().encode(JSON.stringify({ type: 'response', text: response })), { reliable: true, destination_identities: [identity] });
            } catch { trace('command or reply failed'); }
            finally { pending--; }
          });
        };
        const flush = () => submit(segmenter.commit());
        commit.set(identity,flush);
        try {
          for await (const frame of stream) {
            if (commit.get(identity) !== flush || !authorized(identity)) break;
            submit(segmenter.push(frame.data));
          }
        } finally {
          transcription.close();
          if (commit.get(identity) === flush) commit.delete(identity);
        }
      })().catch(() => trace('audio stream failed'));
    });
  }
  await room.connect(url, token, { autoSubscribe: true, dynacast: true });
  return room;
}

async function main() {
  const { LIVEKIT_URL: url, LIVEKIT_TOKEN: token } = process.env;
  if (!url || !token) throw Error('LIVEKIT_URL and LIVEKIT_TOKEN are required');
  const room = await joinVoice(url, token, localControl());
  const shutdown = () => { void room.disconnect(); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
if (require.main === module) void main();



export { RoomEvent } from '@livekit/rtc-node';
