import { randomUUID, createHash } from 'node:crypto';
import { SessionConnectorError, type SessionConnector } from '@fleet/core/dist/session-connector';
import type { PairingStore } from './pairing';

type Binding = { id:string; sessionId:string; generation:string; grant:'read'|'followup' };
type Operation = { id:string; op:'progress'|'followup'; sessionId:string; generation:string; message?:string; idempotencyKey?:string; delegationKey?:string; managerVoice?:true };
type Guard=()=>Promise<boolean>;
type VoiceAnswer=(answer?:string)=>Promise<void>;
type Pending = { binding:Binding; request:Operation; delivered:boolean; guard?:Guard; managerVersion?:string; voiceAnswer?:VoiceAnswer; resolve:(value:unknown)=>void; reject:(error:Error)=>void; timer:ReturnType<typeof setTimeout> };
const validText = (v:unknown, max:number): v is string => typeof v === 'string' && !!v.trim() && v.length <= max && !/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(v);
const states = new Set(['idle','running','waiting','completed','failed','cancelled']);

/** One-process bounded rendezvous. Never retries a possibly accepted write. */
export class PairedBroker {
  private readonly pending = new Map<string,Pending>();
  private readonly turns=new Map<string,{receipt:string;expires:number;version:string;voiceAnswer?:VoiceAnswer}>();
  activeTurn(id:string,receipt:string,version:string) {
    const turn=this.turns.get(id);
    return !!turn && turn.version===version && turn.receipt===receipt && turn.expires>Date.now();
  }
  async finishTurn(id:string,receipt:string,version:string,answer?:string) {
    const turn=this.turns.get(id);
    if (!turn || !this.activeTurn(id,receipt,version) || (answer!==undefined && !turn.voiceAnswer))
      throw new SessionConnectorError('denied');
    // Consume before asynchronous delivery. Never replay private speech to a replacement phone.
    this.turns.delete(id);
    await turn.voiceAnswer?.(answer);
  }
  private readonly usedKeys = new Set<string>();
  private readonly receipts = new Map<string,{binding:Binding;digest:string;expires:number}>();
  constructor(private readonly store:Pick<PairingStore,'authorize'|'list'>, private readonly timeoutMs=10000,
    private readonly managerVersion?:(binding:Binding)=>Promise<string|undefined>) {}
  private async current(binding:Binding) {
    return (await this.store.list()).some(row => row.id === binding.id && row.status === 'claimed' && row.sessionId === binding.sessionId && row.generation === binding.generation && row.grant === binding.grant);
  }
  async call(binding:Binding, request:Omit<Operation,'id'|'sessionId'|'generation'|'managerVoice'>,guard?:Guard,isDelegated=false,voiceAnswer?:VoiceAnswer): Promise<unknown> {
    const managerVersion=request.op==='followup' && !isDelegated ? await this.managerVersion?.(binding) : undefined;
    if (voiceAnswer && !managerVersion) throw new SessionConnectorError('denied');
    if (!await this.current(binding) || (request.op === 'followup' && binding.grant !== 'followup')) throw new SessionConnectorError('denied');
    if (this.pending.size >= 100 || [...this.pending.values()].some(item => item.binding.id === binding.id)) throw new SessionConnectorError('unavailable');
    if (request.op === 'followup') {
      const key = binding.id + ':' + request.idempotencyKey;
      if (this.usedKeys.has(key) || this.usedKeys.size >= 10000) throw new SessionConnectorError('denied');
      this.usedKeys.add(key);
    }
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new SessionConnectorError('timeout')); }, this.timeoutMs);
      this.pending.set(id,{binding,guard,managerVersion,voiceAnswer,request:{...request,id,sessionId:binding.sessionId,generation:binding.generation,
        ...(voiceAnswer ? {managerVoice:true} : {})},delivered:false,resolve,reject,timer});
    });
  }
  async poll(id:string, proof:string, sessionId:string, generation:string): Promise<Operation | null> {
    const grant = await this.store.authorize(id,proof,sessionId,generation);
    if (!grant) throw new SessionConnectorError('denied');
    const item = [...this.pending.values()].find(p => p.binding.id === id && !p.delivered);
    if (!item || item.binding.sessionId !== sessionId || item.binding.generation !== generation || item.binding.grant !== grant.grant || (item.request.op === 'followup' && grant.grant !== 'followup')) return null;
    if (item.guard && (!await item.guard() || this.pending.get(item.request.id)!==item || item.delivered)) return null;
    if (item.request.op==='followup') this.turns.delete(id);
    item.delivered = true;
    return item.request;
  }
  async result(id:string, proof:string, sessionId:string, generation:string, requestId:string, result:unknown): Promise<void> {
    const grant = await this.store.authorize(id,proof,sessionId,generation);
    if (!grant) throw new SessionConnectorError('denied');
    let serialized:string;try { serialized=JSON.stringify(result); } catch { throw new SessionConnectorError('denied'); }
    if (typeof serialized!=='string' || Buffer.byteLength(serialized)>65536) throw new SessionConnectorError('denied');
    const digest=createHash('sha256').update(serialized).digest('hex');
    const now=Date.now();for(const [key,receipt] of this.receipts){if(receipt.expires>now)break;this.receipts.delete(key);}
    let previous=this.receipts.get(requestId);if(previous && previous.expires<=now){this.receipts.delete(requestId);previous=undefined;}
    if(previous){const b=previous.binding;if(b.id!==id||b.sessionId!==sessionId||b.generation!==generation||b.grant!==grant.grant||previous.digest!==digest||!await this.current(b))throw new SessionConnectorError('denied');return;}
    const item = this.pending.get(requestId);
    if (!item || !item.delivered || item.binding.id !== id || item.binding.sessionId !== sessionId || item.binding.generation !== generation || item.binding.grant !== grant.grant || !await this.current(item.binding)) throw new SessionConnectorError('denied');
    if(this.pending.get(requestId)!==item){const raced=this.receipts.get(requestId);if(raced&&raced.binding.id===id&&raced.binding.sessionId===sessionId&&raced.binding.generation===generation&&raced.binding.grant===grant.grant&&raced.digest===digest)return;throw new SessionConnectorError('denied');}
    if(this.receipts.size>=10000)this.receipts.delete(this.receipts.keys().next().value!);
    this.receipts.set(requestId,{binding:{...item.binding},digest,expires:now+600000});
    if (item.managerVersion && result && typeof result==='object') {
      const reply=result as Record<string,unknown>;
      if (reply.sessionId===sessionId && reply.generation===generation && reply.idempotencyKey===item.request.idempotencyKey &&
          typeof reply.requestId==='string' && /^[a-f0-9-]{36}$/i.test(reply.requestId)) {
        if (this.turns.size>=1000) this.turns.delete(this.turns.keys().next().value!);
        this.turns.set(id,{receipt:reply.requestId,expires:Date.now()+15*60*1000,version:item.managerVersion,
          voiceAnswer:reply.response===undefined ? item.voiceAnswer : undefined});
      }
    }
    this.pending.delete(requestId); clearTimeout(item.timer); item.resolve(result);
  }

  connector(binding:Binding, alias:string, guard?:Guard, isDelegated=false,voiceAnswer?:VoiceAnswer): SessionConnector {
    const inspect = async () => {
      const value = await this.call(binding,{op:'progress'});
      if (!value || typeof value !== 'object') throw new SessionConnectorError('invalid-response');
      const row = value as Record<string,unknown>;
      if (row.sessionId !== binding.sessionId || row.generation !== binding.generation || typeof row.state !== 'string' || !states.has(row.state) || typeof row.canFollowUp !== 'boolean' || (row.summary !== undefined && !validText(row.summary, 1000))) throw new SessionConnectorError('invalid-response');
      return {sessionId:binding.sessionId,generation:binding.generation,state:row.state as 'idle'|'running'|'waiting'|'completed'|'failed'|'cancelled',canFollowUp:binding.grant === 'followup' && row.canFollowUp, ...(typeof row.summary === 'string' ? {summary:row.summary} : {})};
    };
    const thisBroker = this;
    return {
      async listSessions() { const row = await inspect(); return [{id:binding.sessionId,name:alias,generation:binding.generation,state:row.state,canFollowUp:row.canFollowUp}]; },
      async inspectProgress(id) { if (id !== binding.sessionId) throw new SessionConnectorError('denied'); return inspect(); },
      async sendFollowUp(id, followUp) {
        if (id !== binding.sessionId || binding.grant !== 'followup' || (followUp.expectedGeneration !== undefined && followUp.expectedGeneration !== binding.generation) || /\b(?:approv(?:e|es|ed|ing|al|als)|authori[sz](?:e|es|ed|ing|ation)|force[\s-]*push)\b|(?:^|\s)--force(?:-with-lease)?\b/i.test(followUp.message) || !validText(followUp.message,2000) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(followUp.idempotencyKey)) throw new SessionConnectorError('denied');
        const value = await thisBroker.call(binding,{op:'followup',message:followUp.message,idempotencyKey:followUp.idempotencyKey},guard,isDelegated,voiceAnswer);
        if (!value || typeof value !== 'object') throw new SessionConnectorError('invalid-response');
        const row = value as Record<string,unknown>;
        if (row.sessionId !== id || row.generation !== binding.generation || row.idempotencyKey !== followUp.idempotencyKey || !validText(row.requestId,256)) throw new SessionConnectorError('invalid-response');
        if (row.response !== undefined && !validText(row.response,500)) throw new SessionConnectorError('invalid-response');
        return {sessionId:id,generation:binding.generation,idempotencyKey:followUp.idempotencyKey,requestId:row.requestId,...(typeof row.response === 'string' ? {response:row.response} : {})};
      },
    };
  }
}

/** A reserved connector namespace whose IDs are pairing IDs, never provider IDs. */
export function pairedNamespace(store:Pick<PairingStore,'list'>, broker:PairedBroker): SessionConnector {
  const registered = async () => {
    const all = await store.list();
    if (all.length > 1000) throw new SessionConnectorError('unavailable');
    return all.filter(row => row.status === 'claimed' && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(row.displayName) && row.displayName.length <= 32);
  };
  const bindings = async () => {
    const rows = await registered();
    const counts = new Map<string,number>();
    for (const row of rows) counts.set(row.displayName,(counts.get(row.displayName) ?? 0)+1);
    return rows.filter(row => counts.get(row.displayName) === 1);
  };
  const get = async (id:string) => {
    const row = (await bindings()).find(item => item.id === id);
    if (!row) throw new SessionConnectorError('denied');
    return {row, connector:broker.connector({id:row.id,sessionId:row.sessionId,generation:row.generation,grant:row.grant},row.displayName)};
  };
  return {
    async listSessions() {
      // Discovery is registration only. Live state is fetched only for the selected binding.
      return (await registered()).map(row => ({id:row.id,name:row.displayName,generation:row.generation,
        state:'idle' as const,canFollowUp:row.grant === 'followup'}));
    },
    async inspectProgress(id,options) { const {row,connector} = await get(id); const result = await connector.inspectProgress(row.sessionId,options); const current = await get(id); if (current.row.sessionId !== row.sessionId || current.row.generation !== row.generation || current.row.grant !== row.grant) throw new SessionConnectorError('denied'); return {...result,sessionId:id}; },
    async sendFollowUp(id,followUp,options) { const {row,connector} = await get(id); const result = await connector.sendFollowUp(row.sessionId,followUp,options); const current = await get(id); if (current.row.sessionId !== row.sessionId || current.row.generation !== row.generation || current.row.grant !== row.grant) throw new SessionConnectorError('denied'); return {...result,sessionId:id}; },
  };
}
