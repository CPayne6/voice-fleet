import {createClient, execute, transport, type Provider, type Binding, type State, type Receipt} from '@fleet/agent-sdk';

const binding: Binding = {id:'00000000-0000-4000-8000-000000000001',proof:'fixture',sessionId:'fixture',generation:'g1',grant:'followup'};
const readonly: Provider = {async snapshot(sessionId,generation){return {sessionId,generation,state:'running',canFollowUp:false};}};
const writable: Provider = {
 async snapshot(sessionId,generation){return {sessionId,generation,state:'running',canFollowUp:true};},
 async acceptIfGeneration(request):Promise<Receipt>{return {kind:'accepted',sessionId:request.sessionId,generation:request.expectedGeneration,idempotencyKey:request.idempotencyKey,requestId:'fixture-receipt',response:'fixture answer'};},
 async events(_sessionId,_generation,after){const cursor:string|undefined=after;return {events:[{id:'fixture-event',kind:'completed',occurredAt:'2026-01-01T00:00:00Z'}],cursor:cursor??'1'};},
};
// @ts-expect-error Only supported lifecycle states are accepted.
const invalidState: State = 'archived';
void invalidState;
async function main(){
 const progress=await execute(binding,{id:'request',op:'progress',sessionId:'fixture',generation:'g1'},readonly);
 const state:State=progress.state;const writableHint:boolean=progress.canFollowUp;
 if(state!=='running'||writableHint)throw Error('Unexpected read-only result');
 const result=await execute(binding,{id:'request',op:'followup',sessionId:'fixture',generation:'g1',message:'check fixture',idempotencyKey:'fixture-key'},writable);
 const requestId:string=result.requestId;const response:string|undefined=result.response;
 if(requestId!=='fixture-receipt'||response!=='fixture answer')throw Error('Unexpected follow-up result');
 let blocked=false;try{await execute({...binding,grant:'read'},{id:'request',op:'followup',sessionId:'fixture',generation:'g1',message:'check fixture',idempotencyKey:'fixture-key'},writable);}catch{blocked=true;}if(!blocked)throw Error('Read grant allowed a follow-up');
 const abort=new AbortController();let seen:AbortSignal|null|undefined;
 const fetcher:typeof fetch=async(_url,init)=>{seen=init?.signal;return new Response('{}',{status:200,headers:{'content-type':'application/json'}});};
 const config={origin:'http://127.0.0.1:1',clientId:'fixture',clientSecret:'fixture'};
 const request=transport(config,fetcher);await request('/api/pairing/start',{},undefined,abort.signal);
 abort.abort();if(!seen?.aborted)throw Error('Transport signal did not propagate');
 const enrollmentFetch:typeof fetch=async(url)=>{
  const route=new URL(url.toString()).pathname;
  const result=route.endsWith('/start')?{id:binding.id,code:'fixture-code',expiresAt:'2030-01-01T00:00:00Z'}:
    {id:binding.id,sessionId:binding.sessionId,generation:binding.generation,grant:'read'};
  return new Response(JSON.stringify(result),{status:200,headers:{'content-type':'application/json'}});
 };
 const client=createClient(config,enrollmentFetch);
 const pending=await client.enroll({displayName:'fixture',sessionId:'fixture',generation:'g1'});
 const code:string=pending.code;const proof:string=pending.proof;
 const claimed:Binding=await client.claim(pending);
 if(code!=='fixture-code'||proof!==claimed.proof||claimed.grant!=='read')throw Error('Unexpected enrollment result');
 const stopped=new AbortController();stopped.abort();await client.run(claimed,readonly,stopped.signal);
 console.log('TypeScript SDK consumer passed.');
}
void main().catch(()=>{console.error('TypeScript SDK consumer failed.');process.exitCode=1;});
