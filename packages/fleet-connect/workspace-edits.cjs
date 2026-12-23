'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {TextDecoder}=require('node:util');
const {createHash}=require('node:crypto');

const MAX_FILES=8, MAX_FILE=256*1024, MAX_REPLACEMENT=64*1024;
const fail=()=>{throw Error('Workspace edit unavailable');};
const text=(value,max,empty=false)=>typeof value==='string'&&(empty||value.length>0)&&Buffer.byteLength(value,'utf8')<=max&&!value.includes('\0')&&!/[\uD800-\uDFFF]/u.test(value);
function relativeName(value){
 if(typeof value!=='string'||value.length>240||!value||value.includes('\\')||value.startsWith('/')||value.split('/').some(part=>!part||! /^[A-Za-z0-9][A-Za-z0-9._ -]*$/.test(part)||['node_modules','.git','.github'].includes(part.toLowerCase())))fail();
 return value;
}
function within(root,target){const rel=path.relative(root,target);return !!rel&&rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);}
function stablePath(root,name){
 let current=root;for(const part of name.split('/')){current=path.join(current,part);const stat=fs.lstatSync(current);if(stat.isSymbolicLink())fail();}
 const resolved=fs.realpathSync(current);if(!within(root,resolved))fail();return current;
}
function readFd(fd,size){const buf=Buffer.alloc(size);let n=0;while(n<size){const count=fs.readSync(fd,buf,n,size-n,n);if(!count)fail();n+=count;}return buf;}
function sameFile(root,name,fd,expected){
 const target=stablePath(root,name),opened=fs.fstatSync(fd),visible=fs.statSync(target);
 if(!opened.isFile()||opened.nlink!==1||opened.dev!==visible.dev||opened.ino!==visible.ino||opened.size!==expected.length||!readFd(fd,opened.size).equals(expected))fail();
}
function writeFd(fd,data){fs.ftruncateSync(fd,0);let n=0;while(n<data.length){const count=fs.writeSync(fd,data,n,data.length-n,n);if(count<=0)fail();n+=count;}fs.fsyncSync(fd);}
function cleanEnv(){const env={PATH:process.env.PATH||'',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0',LC_ALL:'C'};for(const key of ['SystemRoot','SYSTEMROOT','TEMP','TMP'])if(process.env[key])env[key]=process.env[key];return env;}
function git(root,args){
 const env=cleanEnv();
 return execFileSync('git',['-c','core.fsmonitor=false','-c','core.pager=cat','--literal-pathspecs',...args],{cwd:root,env,encoding:'utf8',timeout:10000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe'],windowsHide:true});
}
function nodeMode(root,name){
 const ext=path.extname(name).toLowerCase();if(ext==='.mjs')return 'module';if(ext==='.cjs')return 'commonjs';if(ext!=='.js')return null;
 let dir=path.dirname(path.join(root,name));while(true){const file=path.join(dir,'package.json');if(fs.existsSync(file)){const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>65536)fail();const pkg=JSON.parse(fs.readFileSync(file,'utf8'));return pkg.type==='module'?'module':'commonjs';}if(dir===root)break;const parent=path.dirname(dir);if(parent===dir||!within(root,dir))fail();dir=parent;}return 'commonjs';
}
function checkJavaScript(root,item){const mode=nodeMode(root,item.name);if(!mode)return false;execFileSync(process.execPath,['--check','--input-type='+mode,'-'],{input:item.replacement,cwd:root,env:cleanEnv(),timeout:10000,maxBuffer:1024*1024,stdio:['pipe','pipe','pipe'],windowsHide:true});return true;}
const digest=data=>createHash('sha256').update(data).digest('hex');
function equalOwnership(a,b){if(!a||typeof a!=='object'||Array.isArray(a))return false;const left=Object.keys(a).sort(),right=Object.keys(b).sort();return left.length===right.length&&left.every((key,i)=>key===right[i]&&a[key]===b[key]);}
/** Operator-controlled capability. Callbacks are scoped to a pinned local binding. */
function createEditCapability({workspace,connectionId,allowEdits,grant,authorize,loadOwnership,saveOwnership}) {
 if(typeof workspace!=='string'||!path.isAbsolute(workspace)||!text(connectionId,200)||allowEdits!==true||grant!=='followup'||typeof authorize!=='function'||typeof loadOwnership!=='function'||typeof saveOwnership!=='function')fail();
 let root;try{root=fs.realpathSync(workspace);if(!fs.statSync(root).isDirectory()||fs.realpathSync(git(root,['rev-parse','--show-toplevel']).trim())!==root)fail();}catch{fail();}
 let busy=false;
 return Object.freeze({async apply(input){
  if(busy)fail();busy=true;
  const handles=[],written=[];let previous,next,saveAttempted=false;
  try{
   if(!input||Object.keys(input).sort().join(',')!=='changes,connectionId'||input.connectionId!==connectionId||!Array.isArray(input.changes)||!input.changes.length||input.changes.length>MAX_FILES)fail();
   if(await authorize()!==true)fail();
   const saved=await loadOwnership({connectionId,workspace:root});if(!saved||typeof saved!=='object'||Array.isArray(saved)||Object.keys(saved).length>1000)fail();
   const ownership=Object.create(null);for(const [name,hash] of Object.entries(saved)){relativeName(name);if(typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash))fail();ownership[name]=hash;}
   previous=Object.freeze({...ownership});
   const seen=new Set();
   for(const change of input.changes){
    if(!change||typeof change!=='object'||Array.isArray(change)||Object.keys(change).sort().join(',')!=='after,before,path'||!text(change.before,MAX_REPLACEMENT)||!text(change.after,MAX_REPLACEMENT,true))fail();
    const name=relativeName(change.path),key=process.platform==='win32'?name.toLowerCase():name;if(seen.has(key))fail();seen.add(key);
    git(root,['ls-files','--error-unmatch','--',name]);git(root,['cat-file','-e','HEAD:'+name]);
    git(root,['diff','--cached','--quiet','--no-ext-diff','--no-textconv','HEAD','--',name]);
    const target=stablePath(root,name),flags=fs.constants.O_RDWR|(fs.constants.O_NOFOLLOW||0),fd=fs.openSync(target,flags);handles.push({fd});
    const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.nlink!==1||stat.size>MAX_FILE)fail();
    const original=readFd(fd,stat.size);sameFile(root,name,fd,original);
    if(git(root,['status','--porcelain=v1','--untracked-files=no','--',name]).length && ownership[name]!==digest(original))fail();
    const source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(original);if(source.includes('\0'))fail();
    const first=source.indexOf(change.before);if(first<0||source.indexOf(change.before,first+1)!==-1)fail();
    const next=source.slice(0,first)+change.after+source.slice(first+change.before.length);const replacement=Buffer.from(next,'utf8');if(replacement.length>MAX_FILE||replacement.equals(original))fail();
    Object.assign(handles[handles.length-1],{name,original,replacement});
   }
   if(Object.keys(ownership).length+handles.filter(item=>!Object.hasOwn(ownership,item.name)).length>1000)fail();
   for(const item of handles){if(await authorize()!==true)fail();git(root,['diff','--cached','--quiet','--no-ext-diff','--no-textconv','HEAD','--',item.name]);sameFile(root,item.name,item.fd,item.original);written.push(item);writeFd(item.fd,item.replacement);}
   git(root,['diff','--check','--no-ext-diff','--no-textconv','--',...handles.map(item=>item.name)]);
   let javascriptChecked=0;for(const item of handles)if(checkJavaScript(root,item))javascriptChecked++;
   if(await authorize()!==true)fail();
   for(const item of handles){sameFile(root,item.name,item.fd,item.replacement);ownership[item.name]=digest(item.replacement);}
   next=Object.freeze({...ownership});saveAttempted=true;
   if(await saveOwnership({connectionId,workspace:root,files:next,expected:previous,rollback:false})!==true)fail();
   if(await authorize()!==true)fail();
   for(const item of handles){git(root,['diff','--cached','--quiet','--no-ext-diff','--no-textconv','HEAD','--',item.name]);sameFile(root,item.name,item.fd,item.replacement);}
   return {status:'checked',files:handles.length,check:'passed',javascriptChecked};
  }catch{
   let restored=true;
   for(const item of written.reverse())try{const stat=fs.fstatSync(item.fd);if(stat.size>item.replacement.length)fail();const current=readFd(item.fd,stat.size);if(!item.replacement.subarray(0,current.length).equals(current))fail();sameFile(root,item.name,item.fd,current);writeFd(item.fd,item.original);}catch{restored=false;}
   if(saveAttempted){
    try{if(await saveOwnership({connectionId,workspace:root,files:previous,expected:next,rollback:true})!==true){const current=await loadOwnership({connectionId,workspace:root,rollback:true});if(!equalOwnership(current,previous))restored=false;}}catch{restored=false;}
   }
   if(!restored)throw Error('Workspace edit could not be restored');
   fail();
  }finally{for(const item of handles)try{fs.closeSync(item.fd);}catch{}busy=false;}
 }});
}
module.exports={createEditCapability};
