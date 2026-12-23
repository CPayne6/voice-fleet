import { PairedBroker, pairedNamespace } from './paired-broker';
import { HostedDevices, type HostedOwner } from './hosted-devices';
import type { PairingStore } from './pairing';
import { SessionConnectorError } from '@fleet/core/dist/session-connector';

/** Each broker has exactly one verified issuer/subject, including its pending operations. */
export class HostedBrokers {
  private readonly brokers=new Map<string,PairedBroker>();
  constructor(private readonly devices:HostedDevices,private readonly timeoutMs=10000) {}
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
    const broker=new PairedBroker(store,this.timeoutMs);this.brokers.set(key,broker);return broker;
  }
  namespace(owner:HostedOwner) {
    const store={list:async()=>this.devices.list(owner)} as unknown as Pick<PairingStore,'list'>;
    return pairedNamespace(store,this.broker(owner));
  }
  async poll(deviceId:string,id:string,proof:string,sessionId:string,generation:string) {
    const grant=await this.devices.authorize(deviceId,id,proof,sessionId,generation);
    if(!grant) throw new SessionConnectorError('denied');
    return this.broker(grant.owner).poll(id,proof,sessionId,generation);
  }
  async result(deviceId:string,id:string,proof:string,sessionId:string,generation:string,requestId:string,result:unknown) {
    const grant=await this.devices.authorize(deviceId,id,proof,sessionId,generation);
    if(!grant) throw new SessionConnectorError('denied');
    return this.broker(grant.owner).result(id,proof,sessionId,generation,requestId,result);
  }
}
