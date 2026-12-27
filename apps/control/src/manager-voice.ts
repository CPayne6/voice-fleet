import { randomUUID } from 'node:crypto';
import type { HostedOwner } from './hosted-devices';
import type { HostedBrokers } from './hosted-broker';
import { destructiveIntent } from './jobs';

const unavailable='Voice manager unavailable. Check your selection and reconnect the call.';
const uncertain='Delivery to the manager is uncertain. Check that session before trying again.';

/** Bind a voice call to the exact grant version in effect when it joined. */
export function managerVoice(brokers:HostedBrokers,owner:HostedOwner) {
  const devices=brokers.devices;
  return {
    version:async()=> (await devices.manager(owner))?.version,
    async send(version:string,message:string,authorized:()=>boolean,
      deliver:(text:string,valid:()=>Promise<boolean>)=>Promise<void>, deferred?:()=>void) {
      if (!authorized() || destructiveIntent(message)) return 'Cannot send this instruction by voice.';
      const current=async()=>authorized() && (await devices.manager(owner))?.version===version && authorized();
      const choice=await devices.manager(owner);
      if(!choice || choice.version!==version) return unavailable;
      const row=(await devices.list(owner)).find(binding=>binding.id===choice.bindingId);
      if(!row || !brokers.online(owner,row) || row.grant!=='followup' || !await current()) return unavailable;
      const manager=brokers.broker(owner).connector(row,row.displayName,current,false,async answer=>{
        const text=answer ? 'Manager '+row.displayName+': '+answer : 'Manager '+row.displayName+' replied without sharing the answer.';
        await deliver(text,current);
      });
      try {
        const status=await manager.inspectProgress(row.sessionId);
        if(status.sessionId!==row.sessionId || status.generation!==row.generation ||
           status.state!=='running' || !status.canFollowUp || !await current()) return unavailable;
      } catch { return unavailable; }
      const idempotencyKey=randomUUID();
      try {
        const receipt=await manager.sendFollowUp(row.sessionId,{expectedGeneration:row.generation,message,idempotencyKey});
        if(receipt.sessionId!==row.sessionId || receipt.generation!==row.generation ||
           receipt.idempotencyKey!==idempotencyKey || !await current()) return uncertain;
        if('response' in receipt && typeof receipt.response==='string' && receipt.response.trim())
          return 'Manager '+row.displayName+': '+receipt.response;
        deferred?.();
        return 'Instruction accepted by manager '+row.displayName+'.';
      } catch { return uncertain; }
    }
  };
}
