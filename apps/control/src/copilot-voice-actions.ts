import {randomUUID} from 'node:crypto';
import {CopilotService} from './copilot-service';import type {Owner} from './copilot-store';
/** Pending task text stays server-side and is bound to the exact authenticated phone. */
export function copilotVoiceActions(service:CopilotService,owner:Owner){
 const pending=new Map<string,{bindingId:string;repo:string;branch:string;goal:string;idempotencyKey:string;expires:number}>();
 return {
  async prepare(identity:string,repo:string,branch:string,goal:string){for(const [id,item] of pending)if(item.expires<Date.now())pending.delete(id);if(!identity.startsWith('phone-')||pending.size>=100||!goal.trim()||goal.length>2000)return 'Copilot task preparation is unavailable.';const {bindings}=await service.bindings(owner);const matches=bindings.filter(x=>x.repo.toLowerCase()===repo);if(matches.length!==1)return matches.length?'That Copilot repository name is ambiguous.':'That Copilot repository is not selected.';pending.set(identity,{bindingId:matches[0].id,repo,branch,goal:goal.trim(),idempotencyKey:randomUUID(),expires:Date.now()+60000});return `Ready to start a Copilot task on ${repo}, branch ${branch}. Say Fleet, confirm Copilot task to start.`;},
  async confirm(identity:string,authorized:()=>boolean){const task=pending.get(identity);pending.delete(identity);if(!task||task.expires<Date.now()||!authorized())return 'No Copilot task is waiting for confirmation.';try{const result=await service.start(owner,{bindingId:task.bindingId,prompt:task.goal,baseRef:task.branch,idempotencyKey:task.idempotencyKey,consent:true},authorized);return 'status' in result?'Copilot task outcome is unknown. Check the task list before trying again.':'Copilot task started for '+task.repo+'.';}catch{return 'Copilot task could not be confirmed. Check the task list before trying again.';}}
 };
}
