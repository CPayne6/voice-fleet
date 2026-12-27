'use strict';
// Requires the PC speech models. Never grants a browser permission or opens hardware.
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {fork}=require('node:child_process');
const {once}=require('node:events');
const {freePorts}=require('../usb-voice-check/launch.cjs');
const {createSpeechService}=require('../../apps/control/dist/speech');
const {chromium}=require(require.resolve('playwright-core',{paths:[path.resolve(__dirname,'../../apps/control')]}));

test('synthetic input, transcript review, explicit send and muted private reply', {skip:process.env.FLEET_CHECK_VOICE!=='1', timeout:130000},async t=>{
  const server=fork(path.join(__dirname,'start.cjs'),['--voice','--demo'],{silent:true});
  const exited=once(server,'exit');
  let ready=false;
  server.stdout.on('data',chunk=>{if(chunk.toString().includes('Local voice ready'))ready=true});
  server.stderr.pipe(process.stderr);
  let browser;
  t.after(async()=>{
    await browser?.close();
    if(server.connected)server.disconnect();
    await exited;
    if(ready)await waitForRelease();
  });
  const [{catalog,verificationUri}]=await Promise.race([once(server,'message'),exited.then(()=>assert.fail('Service stopped'))]);
  assert.ok(ready,'Both isolated speech services must start');
  const {chrome,spki,ownerOrigin}=require(path.join(catalog,'packages/fleet-connect/dev-browser.json'));
  const fixture=await createSpeechService(true)('fixture',{text:'Fleet, ask Atlas to check the login form.'});
  browser=await chromium.launch({executablePath:chrome,headless:true,args:['--mute-audio','--use-fake-device-for-media-stream','--ignore-certificate-errors-spki-list='+spki]});
  const context=await browser.newContext({viewport:{width:390,height:844},permissions:[]});
  const requests=[],errors=[];
  await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==ownerOrigin)return route.abort();
    requests.push(url.pathname);
    return route.continue();
  });
  await context.addInitScript(async wav=>{
    if(location.protocol!=='https:'||!navigator.mediaDevices)return;
    window.opens=0;
    window.stops=0;
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{
      window.opens++;
      const context=new AudioContext();
      const dest=context.createMediaStreamDestination();
      const node=context.createBufferSource();
      node.buffer=await context.decodeAudioData(Uint8Array.from(atob(wav),c=>c.charCodeAt(0)).buffer);
      node.connect(dest);
      const track=dest.stream.getAudioTracks()[0];
      const stop=track.stop.bind(track);
      track.stop=()=>{window.stops++;stop();void context.close()};
      node.onended=()=>{window.finished=true};
      node.start(context.currentTime+.5);
      return dest.stream;
    }});
  },fixture.toString('base64'));
  const page=await context.newPage();
  page.on('pageerror',error=>errors.push(error.name+' '+error.message.split('https:')[0].slice(0,100)));
  page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text().split(':')[0].slice(0,48))});
  page.setDefaultTimeout(12000);
  const button=name=>page.getByRole('button',{name,exact:true});
  const ca=require('node:fs').readFileSync(path.join(catalog,'../cert.pem'));
  async function probe(origin,cookie,expected){
    const headers={origin,'X-Fleet-Manager':'stale','Content-Type':'application/json',cookie};
    const status=await new Promise((resolve,reject)=>{
      require('node:https').request(ownerOrigin+'/dev/manager/ready',{ca,agent:false,method:'POST',headers},r=>{
        r.resume();resolve(r.statusCode)
      }).on('error',reject).end('{}')
    });
    assert.equal(status,expected)
  }
  await probe(ownerOrigin,'',401);
  await page.goto(verificationUri);
  await page.locator('input[value=followup]').check();
  await button('Grant access').click();
  await page.getByRole('link',{name:'Open voice manager'}).click();
  const choice=page.getByRole('radio',{name:/demo-echo/});
  await choice.check();
  await button('Save voice manager').click();
  await button('Record message').waitFor();
  assert.equal(await page.evaluate(()=>window.opens),0);
  const cookie=(await context.cookies(ownerOrigin)).map(c=>c.name+'='+c.value).join('; ');
  assert.ok(cookie);
  await probe(ownerOrigin,cookie,403);
  await probe('https://foreign.invalid',cookie,403);
  await button('Record message').click();
  await button('Stop recording').waitFor();
  await button('Cancel').click();
  assert.equal(await page.evaluate(()=>window.stops),1);
  assert.equal(requests.includes('/dev/manager/transcribe'),false);
  await page.evaluate(()=>{window.finished=false});
  await button('Record message').click();
  await button('Stop recording').waitFor();
  await page.waitForFunction(()=>window.finished);
  await button('Stop recording').click();
  await page.getByText('Review the transcript before sending.').waitFor();
  assert.equal(await page.evaluate(()=>window.stops),2);
  assert.match(await page.locator('#turn').inputValue(),/fleet.*ask atlas to check the login form/i);
  assert.equal(requests.includes('/dev/manager/turn'),false);
  await button('Send').click();
  await page.getByText(/Demo only.*login form.*no action/i).waitFor();
  assert.equal(requests.includes('/dev/manager/speak'),false);
  const spoken=page.waitForResponse(r=>r.url().endsWith('/dev/manager/speak'));
  await button('Play reply').click();
  assert.equal((await spoken).headers()['content-type'],'audio/wav');
  await page.getByText('Playing on this device').waitFor();
  await button('Stop playback').click();
  assert.equal(requests.filter(p=>p==='/dev/manager/turn').length,1);
  assert.deepEqual(errors,[]);
});

// WSL's localhost forwarder can briefly outlive the WSL process.
async function waitForRelease(){
  for(let attempt=0;;attempt++){
    try{return await freePorts([8080,8880])}
    catch(error){
      if(error.code!=='EADDRINUSE'||attempt===49)throw error;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
  }
}
