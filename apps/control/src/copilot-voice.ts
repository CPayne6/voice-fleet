import {normalizeSessionName} from '@fleet/core';
import {SessionConnectorError,type SessionConnector,type ExternalSessionState} from '@fleet/core/dist/session-connector';
import {CopilotService} from './copilot-service';import type {Owner} from './copilot-store';
/** Read-only voice discovery of selected repositories, never an implicit task launch. */
export function copilotVoiceConnector(service:CopilotService,owner:Owner):SessionConnector{
 async function sessions(){const {bindings}=await service.bindings(owner),counts=new Map<string,number>();for(const b of bindings){const name=b.repo.toLowerCase();if(normalizeSessionName(name)===name)counts.set(name,(counts.get(name)??0)+1);}return bindings.filter(b=>counts.get(b.repo.toLowerCase())===1).map(b=>({id:b.id,name:b.repo.toLowerCase(),state:'idle' as const,canFollowUp:false}));}
 return {
  async listSessions(){return sessions();},
  async inspectProgress(id){const selected=(await sessions()).find(x=>x.id===id);if(!selected)throw new SessionConnectorError('not-found');const {tasks}=await service.tasks(owner,id);const order:ExternalSessionState[]=tasks.map(t=>t.state==='in_progress'?'running':t.state==='queued'||t.state==='waiting_for_user'?'waiting':t.state==='timed_out'?'failed':t.state as ExternalSessionState);const state:ExternalSessionState=order.includes('running')?'running':order.includes('waiting')?'waiting':order.includes('failed')?'failed':order.includes('completed')?'completed':order.includes('cancelled')?'cancelled':'idle';return {sessionId:id,state,canFollowUp:false};},
  async sendFollowUp(){throw new SessionConnectorError('denied');}
 };
}
