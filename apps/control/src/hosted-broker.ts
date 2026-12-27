import { PairedBroker, pairedNamespace } from './paired-broker';
import { HostedDevices, type HostedOwner } from './hosted-devices';
import type { PairingStore } from './pairing';
import { SessionConnectorError } from '@fleet/core/dist/session-connector';

/** Each broker has exactly one verified issuer/subject, including its pending operations. */
export class HostedBrokers {
  private readonly brokers=new Map<string,PairedBroker>();
  private readonly lastSeen=new Map<string,number>();
  constructor(readonly devices:HostedDevices,private readonly timeoutMs=10000,private readonly now=Date.now) {}
  private key(owner:HostedOwner, binding:{deviceId:string;id:string;sessionId:string;generation:string;grant:string}) {
    return JSON.stringify([owner.issuer,owner.subject,binding.deviceId,binding.id,binding.sessionId,binding.generation,binding.grant]);
  }
  /** Recent authenticated poll, not evidence of provider login or task execution. */
  online(owner:HostedOwner,binding:{deviceId:string;id:string;sessionId:string;generation:string;grant:string;status:string}):boolean {
    if(binding.status!=='claimed'||!['read','followup'].includes(binding.grant)) return false;
    const seen=this.lastSeen.get(this.key(owner,binding)), now=this.now();
    return seen!==undefined && now>=seen && now-seen<30000;
  }
  broker(owner:HostedOwner):PairedBroker {
    const key=JSON.stringify([owner.issuer,owner.subject]);
    const current=this.brokers.get(key); if(current) return current;
    if(this.brokers.size>=1000) throw new SessionConnectorError('unavailable');
    const store={
      list:async()=>this.devices.list(owner),
      authorize:async(id:string,proof:string,sessionId:string,generation:string)=>{
        const binding=await this.devices.authorizeBinding(id,proof,sessionId,generation);
        return binding && binding.owner.issuer===owner.issuer && binding.owner.subject===owner.subject ? binding : null;
      },
    } as unknown as Pick<PairingStore,'list'|'authorize'>;
    const broker=new PairedBroker(store,this.timeoutMs,async binding=>{
      const choice=await this.devices.manager?.(owner);
      return choice?.bindingId===binding.id ? choice.version : undefined;
    });
    this.brokers.set(key,broker);return broker;
  }
  namespace(owner:HostedOwner) {
    const store={list:async()=>this.devices.list(owner)} as unknown as Pick<PairingStore,'list'>;
    return pairedNamespace(store,this.broker(owner));
  }
  async poll(deviceId:string,id:string,proof:string,sessionId:string,generation:string) {
    const grant=await this.devices.authorize(deviceId,id,proof,sessionId,generation);
    if(!grant) throw new SessionConnectorError('denied');
    const result=await this.broker(grant.owner).poll(id,proof,sessionId,generation);
    const key=this.key(grant.owner,{deviceId,id,sessionId,generation,grant:grant.grant});
    this.lastSeen.delete(key);
    if(this.lastSeen.size>=1000) this.lastSeen.delete(this.lastSeen.keys().next().value!);
    this.lastSeen.set(key,this.now());
    return result;
  }
  async result(deviceId:string,id:string,proof:string,sessionId:string,generation:string,requestId:string,result:unknown) {
    const grant=await this.devices.authorize(deviceId,id,proof,sessionId,generation);
    if(!grant) throw new SessionConnectorError('denied');
    return this.broker(grant.owner).result(id,proof,sessionId,generation,requestId,result);
  }
}
