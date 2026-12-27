'use strict';
// Temporary local development service. Never expose either listener outside loopback.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),https=require('node:https'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');const {createRequire}=require('node:module');
const repo=path.resolve(__dirname,'../..'),req=createRequire(path.join(repo,'apps/control/dist/main.js'));
const {PGlite}=req('@electric-sql/pglite'),{migrate}=req('./database'),{HostedDevices}=req('./hosted-devices'),{HostedBrokers}=req('./hosted-broker'),{HostedEvents}=req('./hosted-events'),{createHostedHttp}=req('./hosted-http');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-local-dev-'));
const ownerHtml=fs.readFileSync(path.join(__dirname,'owner.html')),ownerJs=fs.readFileSync(path.join(__dirname,'owner.js'));
const ssl=process.env.FLEET_DEV_OPENSSL||(process.platform==='win32'?'C:/Program Files/Git/usr/bin/openssl.exe':'openssl');
const { generateCatalog } = require('./catalog.cjs');
let db,ownerServer,deviceServer;
function listen(server){return new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>resolve(server.address().port))})}
function stop(server){return !server?.listening?Promise.resolve():new Promise(r=>server.close(r))}
function deny(res,code=403){res.writeHead(code,{'content-type':'text/plain','cache-control':'no-store'});res.end('Unavailable')}
function sameOrigin(req,origin){return req.headers.origin===origin&&/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')&&(!req.headers['sec-fetch-site']||req.headers['sec-fetch-site']==='same-origin')}
function cookie(req,sessions){const values=(req.headers.cookie||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith('fleet_dev_session='));if(values.length!==1)return false;const token=values[0].slice('fleet_dev_session='.length),expires=sessions.get(token);if(!expires||expires<=Date.now()){sessions.delete(token);return false}return true}
async function main(){
  execFileSync(ssl,['req','-x509','-newkey','rsa:2048','-nodes','-keyout',path.join(dir,'key.pem'),'-out',path.join(dir,'cert.pem'),'-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1'],{stdio:'ignore'});
  const key=fs.readFileSync(path.join(dir,'key.pem')),cert=fs.readFileSync(path.join(dir,'cert.pem'));
  db=new PGlite();await migrate((sql,params)=>db.query(sql,params));
  let ownerApp,deviceApp,ownerOrigin,deviceOrigin;const sessions=new Map(),assertion=crypto.randomBytes(32).toString('base64url');

  ownerServer=https.createServer({key,cert},(q,r)=>{if(!ownerOrigin||q.headers.host!==new URL(ownerOrigin).host)return deny(r);r.setHeader('Cache-Control','no-store');r.setHeader('X-Content-Type-Options','nosniff');r.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    if(q.method==='GET'&&q.url?.split('?')[0]==='/owner.css'){r.writeHead(200,{'content-type':'text/css; charset=utf-8'});return r.end(fs.readFileSync(path.join(__dirname,'owner.css')))}
    if(q.method==='GET'&&q.url?.split('?')[0]==='/dev.js'){r.writeHead(200,{'content-type':'application/javascript; charset=utf-8'});return r.end(ownerJs)}
    if(q.method==='GET'&&['/','/device'].includes(q.url?.split('?')[0])){r.writeHead(200,{'content-type':'text/html; charset=utf-8'});return r.end(ownerHtml)}
    if(q.url==='/dev/session'&&q.method==='POST'){if(!sameOrigin(q,ownerOrigin))return deny(r);let body='';q.on('data',c=>{body+=c;if(body.length>1024)q.destroy()});q.on('end',()=>{if(body!=='{}')return deny(r);const session=crypto.randomBytes(32).toString('base64url');sessions.set(session,Date.now()+900000);r.writeHead(204,{'Set-Cookie':'fleet_dev_session='+session+'; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=900'});r.end()});return;}
    if(!cookie(q,sessions))return deny(r,401);delete q.headers['cf-access-jwt-assertion'];q.headers['cf-access-jwt-assertion']=assertion;ownerApp(q,r);
  });
  deviceServer=https.createServer({key,cert},(q,r)=>{if(!deviceOrigin||q.headers.host!==new URL(deviceOrigin).host)return deny(r);deviceApp(q,r)});
  const op=await listen(ownerServer),dp=await listen(deviceServer);ownerOrigin='https://127.0.0.1:'+op;deviceOrigin='https://127.0.0.1:'+dp;
  const store=new HostedDevices(db,ownerOrigin),brokers=new HostedBrokers(store),events=new HostedEvents(db);const apps=createHostedHttp(store,async token=>{if(token!==assertion)throw Error('denied');return {issuer:'fleet-local-dev',subject:'local-pc'}},ownerOrigin,brokers,events,undefined,undefined,{deviceOrigin});ownerApp=apps.owner;deviceApp=apps.device;
  const catalog=generateCatalog(dir,deviceOrigin);
  console.log('Local Fleet development service is ready. Data and local PC sign-in expire when it stops.');console.log('Temporary catalog:',catalog);console.log('Codex: codex plugin marketplace add "'+catalog+'" then codex plugin add fleet-connect@fleet');console.log('Claude: claude plugin marketplace add "'+catalog+'" then claude plugin install fleet-connect@fleet');console.log('Start a new plugin session after installation. Press Ctrl+C to stop.');
}
async function close(){await Promise.all([stop(ownerServer),stop(deviceServer)]);await db?.close();try{fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100})}catch{console.error('Temporary browser profile could not be removed; close the local browser and remove its temporary directory.') }}
main().then(()=>{for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>void close().finally(()=>process.exit(0)))}).catch(()=>{console.error('Local development service failed to start.');void close().finally(()=>process.exit(1))});
