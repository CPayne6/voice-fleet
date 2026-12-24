'use strict';
const {createServer}=require('node:http');
const {randomBytes}=require('node:crypto');
const {createAdapter}=require('./adapter.cjs');
const {mockProvider}=require('./fixture.cjs');

// Disposable example only. Third parties can supply an equivalent isolated fixture.
async function startFixture(){
 const token=randomBytes(32).toString('base64url');
 const ids={write:'fixture-write',other:'fixture-other',read:'fixture-read',ambiguous1:'fixture-ambiguous-a',ambiguous2:'fixture-ambiguous-b'};
 const entries=[{sessionId:ids.write,name:'atlas',allowFollowUp:true},{sessionId:ids.other,name:'beta',allowFollowUp:true},{sessionId:ids.read,name:'readonly'},
  {sessionId:ids.ambiguous1,name:'shared',allowFollowUp:true},{sessionId:ids.ambiguous2,name:'shared',allowFollowUp:true}];
 const grant={accountId:'fixture-account',grantId:'fixture-grant',sessions:entries.map(row=>({...row,generation:'fixture-generation'}))};
 const provider=mockProvider(grant,Object.values(ids));
 for(const row of provider.rows.values()) row.generation='fixture-generation';
 const server=createServer(createAdapter({authenticate:value=>value===token?grant:null,provider}));
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 return {baseUrl:'http://127.0.0.1:'+server.address().port,token,ids,deliveries:()=>provider.deliveries.map(({sessionId,message})=>({sessionId,message})),
  close:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();})};
}
module.exports={startFixture};
