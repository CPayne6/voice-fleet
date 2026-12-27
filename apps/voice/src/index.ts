import { Room, RoomEvent, AudioStream, RemoteAudioTrack, type RemoteParticipant } from '@livekit/rtc-node';
import { WakeGate } from '@fleet/core';
import { ManualTurn, transcribe } from './audio';
import { ManualCommand } from './manual-command';
import { handleTranscript, localControl, type ControlTransport } from './commands';

export async function dataUpdate(payload: Uint8Array, identity: string | undefined, authorized: (identity: string) => boolean, control: ControlTransport): Promise<{ identity: string; text: string } | null> {
  if (!identity?.startsWith('phone-') || !authorized(identity) || payload.byteLength !== 6 || !control.updates) return null;
  const action = new TextDecoder().decode(payload);
  if (action !== 'snooze' && action !== 'digest') return null;
  return { identity, text: await control.updates(action) };
}
/** Keep digest claims until the transport accepts the response. */
export function deliveryControl(control:ControlTransport) {
  let prepared:Awaited<ReturnType<NonNullable<ControlTransport['prepareDigest']>>>|undefined;
  return {
    control:{...control,updates:async(mode:'digest'|'live'|'batch'|'snooze')=>{
      if(mode==='digest' && control.prepareDigest){prepared=await control.prepareDigest();return prepared.text;}
      return await control.updates?.(mode) ?? 'No pending updates.';
    }},
    valid:async()=>!prepared?.valid || await prepared.valid(),
    delivered:async()=>{await prepared?.delivered();prepared=undefined;},
    failed:async()=>{await prepared?.failed();prepared=undefined;},
  };
}
/** Preserve readiness only for the same still-authorized participant across a transport reconnect. */
export class PhoneReadiness<T> {
  private readonly ready=new Map<string,T>();
  private generation=0;
  private reconnecting=false;
  constructor(private readonly current:(identity:string)=>T|undefined,private readonly authorized:(identity:string)=>boolean,private readonly notify?:(identity:string,ready:boolean)=>void) {}
  probe(identity:string,participant:T) {
    const generation=this.generation;
    return ()=>{
      if(this.reconnecting || generation!==this.generation || this.current(identity)!==participant || !this.authorized(identity)) return;
      this.ready.set(identity,participant);this.notify?.(identity,true);
    };
  }
  disconnected(identity:string) {this.ready.delete(identity);this.notify?.(identity,false);}
  reconnectingNow() {this.reconnecting=true;this.generation++;for(const identity of this.ready.keys()) this.notify?.(identity,false);}
  reconnected() {
    this.reconnecting=false;
    for(const [identity,participant] of this.ready) {
      if(this.current(identity)===participant && this.authorized(identity)) this.notify?.(identity,true);
      else this.disconnected(identity);
    }
  }
  clear() {this.generation++;this.reconnecting=true;for(const identity of this.ready.keys()) this.disconnected(identity);}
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
/** Only the currently authorized phone can discard its own capture. */
export function resetForInterruption(identity:string,current:boolean,authorized:(identity:string)=>boolean,reset:()=>void):boolean {
  if(!identity.startsWith('phone-')||!current||!authorized(identity))return false;
  reset();return true;
}
export async function joinVoice(url: string, token: string, control: ControlTransport, authorized:(identity:string)=>boolean = ()=>true, readiness?:(identity:string,ready:boolean)=>void) {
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
  const phoneReadiness=new PhoneReadiness<RemoteParticipant>(identity=>room.remoteParticipants.get(identity),authorized,readiness);
  const closeCapture = (identity: string, capture: Capture) => {
    if (captures.get(identity) !== capture) return;
    captures.delete(identity);
    capture.turn.close();
  };
  room.on(RoomEvent.Reconnecting, () => {
    reconnecting = true;
    phoneReadiness.reconnectingNow();
    for (const capture of captures.values()) capture.reset();
  });
  room.on(RoomEvent.Reconnected, () => { reconnecting = false; phoneReadiness.reconnected(); });
  room.on(RoomEvent.Disconnected, () => {
    phoneReadiness.clear();
    for (const [identity, capture] of captures) closeCapture(identity, capture);
  });
  room.on(RoomEvent.ParticipantDisconnected, participant => {
    phoneReadiness.disconnected(participant.identity);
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
      const markReady = phoneReadiness.probe(identity,participant);
      const current = () => !reconnecting && room.remoteParticipants.get(identity) === participant;
      void ready().then(ok => replyIfCurrent(identity, current, authorized, async () => {
        if (!ok && Date.now() - (lastReadyFailure.get(identity) ?? 0) < 5000) return;
        if (!ok) lastReadyFailure.set(identity, Date.now()); else lastReadyFailure.delete(identity);
        await room.localParticipant?.publishData(new TextEncoder().encode(JSON.stringify(ok
          ? {type:'ready'} : {type:'response',text:'Local speech recognition is unavailable. Check the server and try again.'})),
          {reliable:true,destination_identities:[identity]});
        if(ok && current() && authorized(identity) && room.localParticipant) markReady();
      })).catch(()=>{});
    }
    if(action==='reset') {
      const capture=captures.get(participant.identity);
      resetForInterruption(participant.identity,!!capture && !reconnecting && capture.participant===participant && room.remoteParticipants.get(participant.identity)===participant,authorized,()=>capture!.reset());
      return;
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
    const delivery=deliveryControl(control);
    void dataUpdate(payload, identity, authorized, delivery.control).then(async update => {
      if (!update || !await delivery.valid() || room.remoteParticipants.get(identity)!==participant || !authorized(identity) || !room.localParticipant) return;
      await room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify({type:'response',text:update.text})), {reliable:true,destination_identities:[identity]});
      await delivery.delivered();
    }).catch(()=>{}).finally(()=>{void delivery.failed().catch(()=>{});});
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
        const repair = new ManualCommand();
        let pending = 0;
        let queue = Promise.resolve();
        const reset = () => { turn.reset(); gate.reset(); repair.reset(); };
        const baseCurrent = () => captures.get(identity) === capture && !reconnecting && authorized(identity);
        const submit = (sequence?: number) => {
          if (!baseCurrent() || track.muted) return;
          const segment = turn.commit(sequence);
          if (!segment) {
            if(turn.lastResult==='empty') {gate.reset();void replyIfCurrent(identity,baseCurrent,authorized,async()=>{
              await room.localParticipant?.publishData(new TextEncoder().encode(JSON.stringify({type:'response',text:repair.noInput().reply})),{reliable:true,destination_identities:[identity]});
            }).catch(()=>{});}
            return;
          }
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
              const resolved=repair.resolve(text,gate,process.env.FLEET_WAKE_PHRASE || 'Fleet',!!control.managerInstruction);
              if ('reply' in resolved) { await replyIfCurrent(identity,current,authorized,async()=>{
                await room.localParticipant?.publishData(new TextEncoder().encode(JSON.stringify({type:'response',text:resolved.reply})),{reliable:true,destination_identities:[identity]});
              });return; }
              const command=resolved.command;
              trace('command resolved');
              const delivery=deliveryControl(control);
              try {
              const response = await handleTranscript(
                new TextEncoder().encode(JSON.stringify({ type: 'transcript', text: command })), delivery.control,
                async () => {
                  if (!current()) return;
                  await room.localParticipant?.publishData(new TextEncoder().encode(JSON.stringify({ type: 'interrupt' })),
                    { reliable: true, destination_identities: [identity] });
                }, identity,resolved.manager);
              if (response !== null && await delivery.valid() && current() && room.localParticipant) { await room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify({ type: 'response', text: response })), { reliable: true, destination_identities: [identity] }); await delivery.delivered(); }
              } finally { await delivery.failed(); }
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
