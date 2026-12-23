#!/usr/bin/env node
'use strict';
const http=require('node:http');
function port(value,fallback){const raw=value??String(fallback);if(!/^\d{1,5}$/.test(raw)||Number(raw)<1||Number(raw)>65535)throw Error('Invalid port');return Number(raw);}
function get(port,path){return new Promise((resolve,reject)=>{const req=http.get({host:'127.0.0.1',port,path,timeout:2000},res=>{let data='';res.on('data',chunk=>{data+=chunk;if(data.length>4096)req.destroy(Error('Response too large'));});res.on('end',()=>resolve({status:res.statusCode,body:data}));});req.on('timeout',()=>req.destroy(Error('Timed out')));req.on('error',reject);});}
async function check(env=process.env){const owner=port(env.FLEET_HOSTED_OWNER_PORT,3210),device=port(env.FLEET_HOSTED_DEVICE_PORT,3212);if(owner===device)throw Error('Ports must differ');for(const [name,p] of [['owner',owner],['device',device]]){const response=await get(p,'/health');let ready=false;try{ready=JSON.parse(response.body).ready===true}catch{}if(response.status!==200||!ready)throw Error(name+' ingress is not ready');}if((await get(owner,'/')).status!==401)throw Error('Owner ingress did not require authentication');if((await get(device,'/api/account')).status!==404)throw Error('Device ingress exposed owner routes');}
if(require.main===module)check().then(()=>console.log('Hosted ingress readiness passed'),()=>{console.error('Hosted ingress readiness failed');process.exitCode=1;});
module.exports={check};
