import {BadRequestException,ConflictException,GatewayTimeoutException,ServiceUnavailableException} from '@nestjs/common';
import {SessionConnectorError} from '@fleet/core/dist/session-connector';
import {HostedBrokers} from './hosted-broker';
import {HostedDevices,type HostedOwner} from './hosted-devices';

type Target={sessionId:string;generation:string};
type Input=Target & {instruction:string;requestId:string};
const valid=(value:unknown,max:number):value is string=>typeof value==='string'&&!!value.trim()&&value.length<=max&&!/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(value);
const targetValid=(value:Target)=>!!value&&valid(value.sessionId,200)&&valid(value.generation,200);
/** Only the exact owner's claimed binding can be inspected or instructed. */
export class HostedInstructions {
 constructor(private readonly store:HostedDevices,private readonly brokers:HostedBrokers) {}
 private async target(owner:HostedOwner,deviceId:string,bindingId:string,target:Target,write:boolean) {
  if(!targetValid(target))throw new BadRequestException();
  const row=(await this.store.list(owner)).find(item=>item.deviceId===deviceId&&item.id===bindingId&&item.status==='claimed'&&item.sessionId===target.sessionId&&item.generation===target.generation&&(!write||item.grant==='followup'));
  if(!row)throw new ConflictException('Session unavailable');
  return row;
 }
 private failure(error:unknown):never {
  if(error instanceof ConflictException || error instanceof BadRequestException || error instanceof ServiceUnavailableException)throw error;
  if(error instanceof SessionConnectorError && error.code==='timeout')throw new GatewayTimeoutException('Session request timed out');
  if(error instanceof SessionConnectorError && (error.code==='denied'||error.code==='not-found'))throw new ConflictException('Session unavailable');
  throw new ServiceUnavailableException('Session request unavailable');
 }
 async status(owner:HostedOwner,deviceId:string,bindingId:string,target:Target) {
  const row=await this.target(owner,deviceId,bindingId,target,false);
  try {
   const connector=this.brokers.broker(owner).connector(row,row.displayName);
   const result=await connector.inspectProgress(row.sessionId);
   const current=await this.target(owner,deviceId,bindingId,target,false);
   if(current.grant!==row.grant)throw new ConflictException('Session unavailable');
   return {sessionId:row.sessionId,generation:row.generation,state:result.state,canFollowUp:result.canFollowUp,...(result.summary?{summary:result.summary}:{})};
  } catch(error) { this.failure(error); }
 }
 async send(owner:HostedOwner,deviceId:string,bindingId:string,input:Input) {
  if(!targetValid(input)||!valid(input.instruction,2000)||typeof input.requestId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(input.requestId))throw new BadRequestException();
  if(!await this.store.reserveInstruction(owner,deviceId,bindingId,input.sessionId,input.generation,input.requestId))throw new ConflictException('Session unavailable');
  const row=await this.target(owner,deviceId,bindingId,input,true);
  try {
   const connector=this.brokers.broker(owner).connector(row,row.displayName);
   const result=await connector.sendFollowUp(row.sessionId,{message:input.instruction,idempotencyKey:input.requestId,expectedGeneration:row.generation});
   await this.target(owner,deviceId,bindingId,input,true);
   return {sessionId:row.sessionId,generation:row.generation,requestId:input.requestId,status:'accepted' as const,...('response' in result && typeof result.response==='string'?{reply:result.response}:{})};
  } catch(error) { this.failure(error); }
 }
}
