'use strict';
const fs=require('node:fs');const path=require('node:path');const os=require('node:os');const {spawnSync}=require('node:child_process');const {randomUUID}=require('node:crypto');
function crypt(text,protect) {
 if(process.platform!=='win32')return text;
 const method=protect?'Protect':'Unprotect';
 const convert=protect?'[Text.Encoding]::UTF8.GetBytes($inputText)':'[Convert]::FromBase64String($inputText)';
 const result=protect?'[Convert]::ToBase64String($bytes)':'[Text.Encoding]::UTF8.GetString($bytes)';
 const script=`Add-Type -AssemblyName System.Security; $inputText=[Console]::In.ReadToEnd(); $data=${convert}; $bytes=[Security.Cryptography.ProtectedData]::${method}($data,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write(${result})`;
 const child=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{input:text,encoding:'utf8',windowsHide:true,maxBuffer:262144});
 if(child.status!==0||!child.stdout)throw Error('Protected local storage unavailable');return child.stdout;
}
function dircheck(dir) {fs.mkdirSync(dir,{recursive:true,mode:0o700});const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink()||(process.platform!=='win32'&&(s.mode&0o077)))throw Error('Local state directory must be private');}
function store(file,state,{create=false}={}) {
 const dir=path.dirname(file);dircheck(dir);const tmp=path.join(dir,'.fleet-'+randomUUID());let fd;
 try {const serialized=JSON.stringify(state);if(Buffer.byteLength(serialized)>262144)throw Error('Local state exceeds limit');const encoded=crypt(serialized,true);if(Buffer.byteLength(encoded)>262144)throw Error('Local state exceeds limit');fd=fs.openSync(tmp,'wx',0o600);fs.writeFileSync(fd,encoded);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
 if(create) {fs.linkSync(tmp,file);fs.unlinkSync(tmp);} else {const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||(process.platform!=='win32'&&(s.mode&0o077)))throw Error('Unsafe state file');fs.renameSync(tmp,file);}
 } finally {if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(tmp)}catch{}}
}
function load(file){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.size>262144||(process.platform!=='win32'&&(s.mode&0o077)))throw Error('Unsafe state file');return JSON.parse(crypt(fs.readFileSync(file,'utf8'),false));}
function acquire(lock){
 for(let attempt=0;attempt<2;attempt++){
  try{const fd=fs.openSync(lock,'wx',0o600);fs.writeFileSync(fd,String(process.pid));const owned=fs.fstatSync(fd);return ()=>{try{const now=fs.lstatSync(lock);if(now.dev===owned.dev&&now.ino===owned.ino)fs.unlinkSync(lock);}finally{fs.closeSync(fd);}};}
  catch(error){if(error.code!=='EEXIST'||attempt)throw error;const before=fs.lstatSync(lock);if(!before.isFile()||before.isSymbolicLink()||before.size>32)throw Error('Unsafe lock');const pid=Number(fs.readFileSync(lock,'utf8'));if(!Number.isSafeInteger(pid)||pid<1)throw Error('Invalid lock');try{process.kill(pid,0);throw Error('Device already running');}catch(e){if(e.code!=='ESRCH')throw e;}const after=fs.lstatSync(lock);if(after.dev!==before.dev||after.ino!==before.ino)throw Error('Lock changed');fs.unlinkSync(lock);}
 }
 throw Error('Device already running');
}
function mutate(file,fn){const release=acquire(file+'.mutex');try{const state=load(file);const result=fn(state);store(file,state);return result;}finally{release();}}
function defaultPath(){return path.join(os.homedir(),'.fleet-connect','device.json');}
module.exports={store,load,mutate,acquire,defaultPath};
