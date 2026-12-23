'use strict'
const {createServer}=require('node:http'),{createHash}=require('node:crypto'),{mkdtemp,writeFile,readFile,rm}=require('node:fs/promises'),{tmpdir}=require('node:os'),{join,delimiter}=require('node:path'),{spawn}=require('node:child_process'),assert=require('node:assert/strict')
async function executePowerShell(command){
 if(process.platform!=='win32'){console.log('SKIP: PowerShell installer fixture requires Windows');return}
 const payload=Buffer.from('fleet harmless archive fixture'),digest=createHash('sha256').update(payload).digest('hex');const server=createServer((_req,res)=>{res.writeHead(200);res.end(payload)});await new Promise(r=>server.listen(0,'127.0.0.1',r));const dir=await mkdtemp(join(tmpdir(),'fleet-ps-check-'));const argsFile=join(dir,'args.txt');
 try{await writeFile(join(dir,'npx.cmd'),'@echo off\r\necho %* > "%FLEET_TEST_ARGS%"\r\n');command=command.replace('https://devices.example.test/releases/connect.tgz',`http://127.0.0.1:${server.address().port}/fixture.tgz`).replace('b'.repeat(64),digest);const env={...process.env,PATH:dir+delimiter+process.env.PATH,FLEET_TEST_ARGS:argsFile};const code=await new Promise((resolve,reject)=>{const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{env,windowsHide:true,stdio:'pipe'});let err='';child.stderr.on('data',d=>err+=d);child.on('error',reject);child.on('close',n=>n===0?resolve(n):reject(Error(err||`PowerShell exited ${n}`)))});assert.equal(code,0);assert.match(await readFile(argsFile,'utf8'),/fleet-connect connect/);console.log('PASS: generated PowerShell downloaded loopback bytes, checked checksum, and invoked stub')}
 finally{await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true})}
}
module.exports={executePowerShell}
