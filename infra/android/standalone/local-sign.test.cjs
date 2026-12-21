'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {signing}=require('./local-sign.cjs');

test('offline signer validates metadata, verifies output and never overwrites',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-sign-test-'));
  try {
    const apk=path.join(dir,'original.apk'), output=path.join(dir,'signed.apk');
    fs.writeFileSync(apk,'original');
    const checksum=createHash('sha256').update('original').digest('hex'), cert='a'.repeat(64);
    const options={apk,output,keystore:path.join(dir,'key'),alias:'fleet',checksum,packageName:'com.voicefleet.app',versionCode:'1',cert,aapt2:path.join(dir,'aapt2'),apksigner:path.join(dir,'signer')};
    const calls=[];
    const run=(exe,args,interactive)=>{
      calls.push({exe,args,interactive});
      if(exe===options.aapt2) return "package: name='com.voicefleet.app' versionCode='1' versionName='0.1'";
      if(args[0]==='sign') { assert.equal(interactive,true); fs.writeFileSync(args[args.indexOf('--out')+1],'signed'); return ''; }
      assert.deepEqual(args.slice(0,5), ['verify','--min-sdk-version','24','--verbose','--print-certs']);
      return `Verified using v2 scheme (APK Signature Scheme v2): true\nVerified using v3 scheme (APK Signature Scheme v3): true\nSigner #1 certificate SHA-256 digest: ${cert}\n`;
    };
    assert.throws(()=>signing({...options,alias:undefined},run),/metadata/);
    assert.throws(()=>signing({...options,packageName:undefined},run),/metadata/);
    const large=path.join(dir,'large.apk');
    const fd=fs.openSync(large,'w'); fs.ftruncateSync(fd,200*1024*1024+1); fs.closeSync(fd);
    assert.throws(()=>signing({...options,apk:large},run),/too large/);
    const result=signing(options,run);
    assert.equal(fs.readFileSync(output,'utf8'),'signed');
    assert.match(fs.readFileSync(output+'.sha256','utf8'),new RegExp(result.sha256));
    assert.equal(fs.readFileSync(apk,'utf8'),'original');
    assert.throws(()=>signing(options,run));
    assert.equal(fs.readFileSync(output,'utf8'),'signed');
    assert.throws(()=>signing({...options,output:path.join(dir,'bad.apk'),checksum:'0'.repeat(64)},run),/checksum/);
    assert.throws(()=>signing({...options,output:path.join(dir,'bad.apk'),cert:'b'.repeat(64)},run),/certificate/);
    assert.equal(fs.existsSync(path.join(dir,'bad.apk')),false);
    assert.throws(()=>signing({...options,output:path.join(dir,'bad.apk'),versionCode:'2'},run),/version/);
    fs.writeFileSync(path.join(dir,'occupied.apk.sha256'),'keep');
    assert.throws(()=>signing({...options,output:path.join(dir,'occupied.apk')},run),/exists/);
    assert.equal(fs.existsSync(path.join(dir,'occupied.apk')),false);
    assert.equal(calls.filter(call=>call.interactive).length,2);
    assert.ok(calls.every(call=>!call.args.some(arg=>/pass:/i.test(arg))));
    assert.equal(fs.readdirSync(dir).some(name=>name.startsWith('.fleet-sign-')),false);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
