import { createHash } from 'node:crypto';
import type { Application } from 'express';
import type { HostedDevices } from './hosted-devices';
import type { HostedBrokers } from './hosted-broker';

type Context = {deviceId:string; bindingId:string; proof:string};
type Input = {
  answer?:string;
  sessionId:string; generation:string; receipt:string; version:string;
  targetBindingId:string; expectedSessionId:string; expectedGeneration:string;
  requestId:string; instruction:string;
};
const routes=['delegates','delegate','check-delegation','finish-delegation'] as const;
type Operation=typeof routes[number];
const digest=(...values:string[])=>'delegate-'+createHash('sha256').update(JSON.stringify(values)).digest('hex');
function deny():never { throw Error('Delegation unavailable'); }
const text=(value:unknown,limit:number):value is string=>typeof value==='string' && !!value.trim() && value.length<=limit &&
  !/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(value);

/** Only the holder of an active manager turn can delegate to the owner's exact approved sessions. */
export class HostedDelegation {
  constructor(private readonly devices:HostedDevices,private readonly brokers:HostedBrokers) {}
  async run(op:Operation,context:Context,input:Input) {
    const keys=['sessionId','generation','receipt'];
    if(op==='finish-delegation' && input && Object.hasOwn(input,'answer')) {
      if(!text(input.answer,500)) deny();
      keys.push('answer');
    }
    if(op==='delegate'||op==='check-delegation')keys.push('version','targetBindingId','expectedSessionId','expectedGeneration','requestId');
    if(op==='delegate')keys.push('instruction');
    if(!input || Object.keys(input).length!==keys.length || !keys.every(key=>Object.hasOwn(input,key)) ||
        !text(input.receipt,64)) deny();
    const {deviceId,bindingId,proof}=context;
    const {sessionId,generation,receipt,targetBindingId,expectedSessionId,expectedGeneration,requestId,version,instruction}=input;
    const source=await this.devices.authorize(deviceId,bindingId,proof,sessionId,generation);
    if(!source || source.grant!=='followup') deny();
    const {owner}=source;
    const broker=this.brokers.broker(owner);
    const manager=await this.devices.manager(owner);
    if(!manager || manager.bindingId!==bindingId || !broker.activeTurn(bindingId,receipt,manager.version)) deny();
    if(op==='finish-delegation') {
      await broker.finishTurn(bindingId,receipt,manager.version,input.answer);
      return {ok:true};
    }
    const active=async()=>{
      const current=await this.devices.manager(owner);
      return current?.bindingId===bindingId && current.version===manager.version && broker.activeTurn(bindingId,receipt,manager.version);
    };
    const rows=(await this.devices.list(owner)).filter(row=>manager.targetBindingIds.includes(row.id) &&
      row.status==='claimed' && row.grant==='followup' && row.id!==bindingId && row.sessionId!==sessionId);
    if(!await active()) deny();
    if(op==='delegates') return {version:manager.version,agents:rows.map(row=>({
      targetBindingId:row.id, expectedSessionId:row.sessionId, expectedGeneration:row.generation,
      displayName:row.displayName, provider:row.provider,
    }))};
    if(version!==manager.version || typeof requestId!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(requestId)) deny();
    const target=rows.find(row=>row.id===targetBindingId && row.sessionId===expectedSessionId && row.generation===expectedGeneration);
    if(!target) deny();
    const key=digest(bindingId,receipt,version,requestId,targetBindingId,expectedSessionId,expectedGeneration);
    const identity={targetBindingId,sessionId:expectedSessionId,generation:expectedGeneration,requestId};
    if(op==='delegate') {
      if(!text(instruction,2000)) deny();
      if(!await this.devices.reserveInstruction(owner,deviceId,bindingId,sessionId,generation,digest(requestId))) deny();
      if(!await active()) deny();
      const result=await broker.connector(target,target.displayName,active,true).sendFollowUp(expectedSessionId,
        {expectedGeneration,message:instruction,idempotencyKey:key});
      if(!await active() || result.idempotencyKey!==key) deny();
      return {...identity,status:'accepted',...('response' in result && typeof result.response==='string'?{reply:result.response}:{})};
    }
    // Never substitute the target's latest summary for a particular assignment.
    const result=await broker.call(target,{op:'progress',delegationKey:key},active) as Record<string,unknown>;
    if(!await active() || result?.sessionId!==expectedSessionId || result?.generation!==expectedGeneration) deny();
    if(result.delegationKey!==key || typeof result.delegationState!=='string' || !['running','failed','completed'].includes(result.delegationState)) {
      return {...identity,status:'unknown'};
    }
    return {...identity,status:result.delegationState,
      ...(result.delegationState==='completed' && text(result.delegationReply,500)?{reply:result.delegationReply}:{})};
  }
}

export function mountDelegation(device:Application,devices:HostedDevices,brokers:HostedBrokers) {
  const service=new HostedDelegation(devices,brokers);
  for(const op of routes)device.post('/api/devices/:id/bindings/:binding/'+op,(req,res)=>{
    const token=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.get('Authorization')??'');
    if(!token){res.sendStatus(401);return;}
    const context={deviceId:String(req.params.id),bindingId:String(req.params.binding),proof:token[1]};
    void service.run(op,context,req.body).then(value=>res.json(value),()=>res.sendStatus(403));
  });
}
