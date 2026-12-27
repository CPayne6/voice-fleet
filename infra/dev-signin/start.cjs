'use strict';
// Temporary local development service. Never expose either listener outside loopback.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),https=require('node:https'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');const {createRequire}=require('node:module');
const repo=path.resolve(__dirname,'../..'),req=createRequire(path.join(repo,'apps/control/dist/main.js'));
const {PGlite}=req('@electric-sql/pglite'),{migrate}=req('./database'),{HostedDevices}=req('./hosted-devices'),{HostedBrokers}=req('./hosted-broker'),{HostedEvents}=req('./hosted-events'),{createHostedHttp}=req('./hosted-http');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-local-dev-'));
const voiceMode=process.argv.includes('--voice'),demoMode=process.argv.includes('--demo');
const managerMode=voiceMode||demoMode||process.argv.includes('--manager');
let stopVoice,handleVoice,stopDemo;
const template=fs.readFileSync(path.join(__dirname,'owner.html'),'utf8');
const ownerSource=demoMode?template.replace('LOCAL DEVELOPMENT','LOCAL ECHO DEMO · NO REAL AGENT').replace('This chat keeps its normal tool permissions. Phone requests cannot approve actions.','This simulated chat echoes requests and takes no action.'):template;
const ownerHtml=managerMode?ownerSource.replace('Return to your chat to continue.', '<a href="/dev/manager">Open voice manager</a>'):template;
const ownerJs=fs.readFileSync(path.join(__dirname,'owner.js'));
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
  const localOwner={issuer:'fleet-local-dev',subject:'local-pc'};
  let ownerApp,deviceApp,ownerOrigin,deviceOrigin,store;const sessions=new Map(),assertion=crypto.randomBytes(32).toString('base64url');

  if(voiceMode){
    try{ stopVoice=await require('./speech.cjs').startVoice();console.log('Local voice ready for up to 20 minutes.'); }
    catch{console.warn('Local speech unavailable. Check the model paths and ports 8080 and 8880. Typed chat is still available.')}
  }
  ownerServer=https.createServer({key,cert},(q,r)=>{if(!ownerOrigin||q.headers.host!==new URL(ownerOrigin).host)return deny(r);r.setHeader('Referrer-Policy','no-referrer');r.setHeader('Cache-Control','no-store');r.setHeader('X-Content-Type-Options','nosniff');r.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    if(q.method==='GET'&&q.url?.split('?')[0]==='/owner.css'){r.writeHead(200,{'content-type':'text/css; charset=utf-8'});return r.end(fs.readFileSync(path.join(__dirname,'owner.css')))}
    if(q.method==='GET'&&q.url?.split('?')[0]==='/dev.js'){r.writeHead(200,{'content-type':'application/javascript; charset=utf-8'});return r.end(ownerJs)}
    if(q.method==='GET'&&['/','/device'].includes(q.url?.split('?')[0])){r.writeHead(200,{'content-type':'text/html; charset=utf-8'});return r.end(ownerHtml)}
    if (q.url === '/dev/preview' || q.url === '/dev/approve') {
      if (q.method !== 'POST' || !sameOrigin(q, ownerOrigin)) return deny(r);
      let body = '';
      q.on('data', chunk => {body += chunk; if (body.length > 1024) q.destroy();});
      q.on('end', async () => {
        try {
          const input = JSON.parse(body);
          const preview = q.url === '/dev/preview';
          if (Object.keys(input).sort().join(',') !== (preview ? 'code' : 'code,grant,id') ||
              typeof input.code !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{8}){3}$/.test(input.code))
            return deny(r, 400);
          // A preview alone never grants access or sets a session cookie.
          const {id, bindings, expiresAt} = await store.preview(localOwner, input.code);
          if (preview) {
            r.writeHead(200, {'Content-Type':'application/json'});
            return r.end(JSON.stringify({id, expiresAt, bindings:bindings.map(({provider,displayName})=>({provider,displayName}))}));
          }
          if (input.id !== id || !['read','followup'].includes(input.grant)) return deny(r);
          await store.approve(localOwner, id, input.grant);
          const token = crypto.randomBytes(32).toString('base64url');
          sessions.set(token, Date.now()+900000);
          r.writeHead(204, {'Set-Cookie':'fleet_dev_session='+token+'; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=900'});
          r.end();
        } catch { deny(r, 400); }
      });
      return;
    }
    if(!cookie(q,sessions))return deny(r,401);
    if(handleVoice&&['/dev/manager/transcribe','/dev/manager/speak','/dev/manager/ready'].includes(q.url))return void handleVoice(q,r);
    delete q.headers['cf-access-jwt-assertion'];q.headers['cf-access-jwt-assertion']=assertion;ownerApp(q,r);
  });
  deviceServer=https.createServer({key,cert},(q,r)=>{if(demoMode||!deviceOrigin||q.headers.host!==new URL(deviceOrigin).host)return deny(r);deviceApp(q,r)});
  const op=await listen(ownerServer),dp=await listen(deviceServer);ownerOrigin='https://127.0.0.1:'+op;deviceOrigin='https://127.0.0.1:'+dp;
  store=new HostedDevices(db,ownerOrigin);const brokers=new HostedBrokers(store),events=new HostedEvents(db);const apps=createHostedHttp(store,async token=>{if(token!==assertion)throw Error('denied');return localOwner},ownerOrigin,brokers,events,undefined,undefined,{deviceOrigin});ownerApp=apps.owner;deviceApp=apps.device;
  if(stopVoice)handleVoice=require('./speech.cjs').voiceRoutes(stopVoice,brokers,localOwner,ownerOrigin,q=>cookie(q,sessions));
  if(managerMode) await require('./manager.cjs').mount(ownerApp,brokers,q=>cookie(q,sessions),req,{voice:!!stopVoice,demo:demoMode});
  const catalog=generateCatalog(dir,deviceOrigin,ownerOrigin,false,managerMode);
  if(demoMode){
    stopDemo=await require('./demo.cjs').startDemo(store,brokers,catalog);
    console.log('Demo only. Choose Read and send instructions, grant access, then select demo-echo in the voice manager. Press Ctrl+C to stop.');
    return;
  }
  if(managerMode) console.log('After approval open the voice manager in the same browser:',ownerOrigin+'/dev/manager');
  console.log('Local Fleet development service is ready. Data and local PC sign-in expire when it stops.');console.log('Temporary catalog:',catalog);console.log('Codex: codex plugin marketplace add "'+catalog+'" then codex plugin add fleet-connect@fleet');console.log('Claude: claude plugin marketplace add "'+catalog+'" then claude plugin install fleet-connect@fleet');console.log('Start a new plugin session after installation. Press Ctrl+C to stop.');
}
async function close(){await stopDemo?.();await Promise.all([stop(ownerServer),stop(deviceServer),stopVoice?.()]);await db?.close();try{fs.rmSync(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100})}catch{console.error('Temporary browser profile could not be removed; close the local browser and remove its temporary directory.') }}
main().then(()=>{for(const signal of ['SIGINT','SIGTERM','disconnect'])process.once(signal,()=>void close().finally(()=>process.exit(0)))}).catch(()=>{console.error('Local development service failed to start.');void close().finally(()=>process.exit(1))});
