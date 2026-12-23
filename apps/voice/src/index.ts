import { Room, RoomEvent, AudioStream, RemoteAudioTrack, type RemoteParticipant } from '@livekit/rtc-node';
import { WakeGate } from '@fleet/core';
import { ManualTurn, transcribe } from './audio';
import { handleTranscript, localControl, type ControlTransport } from './commands';

export async function dataUpdate(payload: Uint8Array, identity: string | undefined, authorized: (identity: string) => boolean, control: ControlTransport): Promise<{ identity: string; text: string } | null> {
  if (!identity?.startsWith('phone-') || !authorized(identity) || payload.byteLength !== 6 || !control.updates) return null;
  const action = new TextDecoder().decode(payload);
  if (action !== 'snooze' && action !== 'digest') return null;
  return { identity, text: await control.updates(action) };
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
  type Capture = {
    participant: RemoteParticipant;
    track: RemoteAudioTrack;
    turn: ManualTurn;
    submit(sequence?: number): void;
    reset(): void;
  };
  const captures = new Map<string, Capture>();
  let reconnecting = false;
  const closeCapture = (identity: string, capture: Capture) => {
    if (captures.get(identity) !== capture) return;
    captures.delete(identity);
    capture.turn.close();
  };
  room.on(RoomEvent.Reconnecting, () => {
    reconnecting = true;
    for (const capture of captures.values()) capture.reset();
  });
  room.on(RoomEvent.Reconnected, () => { reconnecting = false; });
  room.on(RoomEvent.Disconnected, () => {
    for (const [identity, capture] of captures) closeCapture(identity, capture);
  });
  room.on(RoomEvent.ParticipantDisconnected, participant => {
    const capture = captures.get(participant.identity);
    if (capture?.participant === participant) closeCapture(participant.identity, capture);
  });
  room.on(RoomEvent.TrackUnsubscribed, (track, _publication, participant) => {
    const capture = captures.get(participant.identity);
    if (capture?.participant === participant && capture.track === track) closeCapture(participant.identity, capture);
  });
  room.on(RoomEvent.TrackMuted, (publication, participant) => {
    const capture = captures.get(participant.identity);
    if (capture?.participant === participant && capture.track === publication.track) capture.reset();
  });
  const ready = readinessProbe(process.env.FLEET_LOCAL_STT === '1');
  const lastReadyFailure = new Map<string, number>();
  room.on(RoomEvent.DataReceived, (payload, participant) => {
    if (!participant?.identity?.startsWith('phone-') || !authorized(participant.identity) || payload.byteLength > 22) return;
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
    const sequence = /^commit:([1-9]\d{0,14})$/.exec(action)?.[1];
    if (action === 'commit' || sequence !== undefined) {
      const capture = captures.get(participant.identity);
      if (!reconnecting && capture?.participant === participant && room.remoteParticipants.get(participant.identity) === participant) {
        capture.submit(sequence === undefined ? undefined : Number(sequence));
      }
      return;
    }
    const identity = participant.identity;
    void dataUpdate(payload, identity, authorized, control).then(async update => {
      if (update) await replyIfCurrent(identity, () => room.remoteParticipants.get(identity) === participant, authorized, async () => {
        await room.localParticipant?.publishData(new TextEncoder().encode(JSON.stringify({type:'response',text:update.text})),
          {reliable:true,destination_identities:[identity]});
      });
    }).catch(()=>{});
  });
  if (process.env.FLEET_LOCAL_STT === '1') {
    room.on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
      if (!(track instanceof RemoteAudioTrack) || !participant.identity.startsWith('phone-') || !authorized(participant.identity)) return;
      trace('audio subscribed');
      const identity = participant.identity;
      void (async () => {
        const stream = new AudioStream(track, 16000, 1);
        const previous = captures.get(identity);
        const turn = previous?.participant === participant ? previous.turn : new ManualTurn();
        if (turn === previous?.turn) previous.reset();
        else previous?.turn.close();
        const gate = new WakeGate();
        let pending = 0;
        let queue = Promise.resolve();
        const reset = () => { turn.reset(); gate.reset(); };
        const baseCurrent = () => captures.get(identity) === capture && !reconnecting && authorized(identity);
        const submit = (sequence?: number) => {
          if (!baseCurrent() || track.muted) return;
          const segment = turn.commit(sequence);
          if (!segment) return;
          if (!segment.length) {
            reset();
            const text = 'That turn exceeded one minute. Please repeat it in shorter parts, then tap Send.';
            void replyIfCurrent(identity, baseCurrent, authorized, async () => {
              await room.localParticipant?.publishData(new TextEncoder().encode(JSON.stringify({type:'response',text})),
                {reliable:true,destination_identities:[identity]});
            }).catch(()=>{});
            return;
          }
          if (pending >= 3) return;
          const signal = turn.signal;
          const current = () => baseCurrent() && !signal.aborted;
          trace('audio buffered');
          pending++;
          queue = queue.then(async () => {
            try {
              if (!current()) return;
              let text: string;
              try { text = await transcribe(segment, fetch, 30000, signal); }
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
                }, identity);
              if (response !== null && current()) await room.localParticipant?.publishData(new TextEncoder().encode(JSON.stringify({ type: 'response', text: response })), { reliable: true, destination_identities: [identity] });
            } catch { trace('command or reply failed'); }
            finally { pending--; }
          });
        };
        const capture: Capture = { participant, track, turn, submit, reset };
        captures.set(identity, capture);
        try {
          for await (const frame of stream) {
            if (captures.get(identity) !== capture || !authorized(identity)) break;
            if (!reconnecting && !track.muted) turn.push(frame.data);
          }
        } finally {
          closeCapture(identity, capture);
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
