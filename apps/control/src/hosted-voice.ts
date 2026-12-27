import type { HostedEnvironments } from './hosted-environments';
import { VoiceRoom } from './voice-room';
import { managerVoice } from './manager-voice';
import { HostedBrokers } from './hosted-broker';
import { HostedEvents } from './hosted-events';
import type { HostedOwner } from './hosted-devices';
import type { JobStore } from './jobs';
import {CopilotService} from './copilot-service';
import {copilotVoiceConnector} from './copilot-voice';
import {copilotVoiceActions} from './copilot-voice-actions';

/** Hosted rooms never receive the global job store, plugins, projects, or connectors. */
export class HostedVoices {
 private readonly rooms=new Map<string,VoiceRoom>();
 constructor(private readonly brokers:HostedBrokers,private readonly events:HostedEvents,private readonly copilot?:CopilotService, private readonly environments?:Pick<HostedEnvironments,'connectors'>) {}
 room(owner:HostedOwner):VoiceRoom {
  const key=JSON.stringify([owner.issuer,owner.subject]);const existing=this.rooms.get(key);if(existing)return existing;
  if(this.rooms.size>=1000) throw Error('Voice unavailable');
  const disabled=async()=>{throw Error('Unavailable in hosted mode');};
  const jobs={list:async()=>[],listSessions:async()=>[],runners:async()=>[],create:disabled,createSession:disabled,steer:disabled,history:async()=>[]} as unknown as JobStore;
  const eventStore={valid:(event:Parameters<HostedEvents['valid']>[1],token:string)=>this.events.valid(owner,event,token),claim:(event:Parameters<HostedEvents['claim']>[1])=>this.events.claim(owner,event),confirm:(event:Parameters<HostedEvents['confirm']>[1],token:string)=>this.events.confirm(owner,event,token),unclaim:(event:Parameters<HostedEvents['unclaim']>[1],token:string)=>this.events.unclaim(owner,event,token),pending:()=>this.events.pending(owner),markDelivered:(event:Parameters<HostedEvents['markDelivered']>[1])=>this.events.markDelivered(owner,event),release:(event:Parameters<HostedEvents['release']>[1])=>this.events.release(owner,event)};
  const room=new VoiceRoom(jobs,()=>{},false,undefined,new Map(),undefined,async name=>name==='paired'?this.brokers.namespace(owner):name==='copilot'&&this.copilot?copilotVoiceConnector(this.copilot,owner):undefined,eventStore,true,this.copilot?copilotVoiceActions(this.copilot,owner):undefined,
    this.environments ? () => this.environments!.connectors(owner) : undefined,managerVoice(this.brokers,owner));
  this.rooms.set(key,room);return room;
 }
 async close():Promise<void>{await Promise.all([...this.rooms.values()].map(room=>room.close()));this.rooms.clear();}
}
