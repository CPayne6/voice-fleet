const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {existsSync,mkdirSync,readFileSync}=require('node:fs');
const {join,resolve}=require('node:path');
const cwd=resolve('artifacts/asr');
const model='sherpa-onnx-streaming-zipformer-en-20M-2023-02-17';
const archive=join(cwd,'model.tar.bz2');
mkdirSync(cwd,{recursive:true});
if(!existsSync(archive)) execFileSync('curl',['-fsSL','--proto','=https','--proto-redir','=https','--max-time','200',
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/'+model+'.tar.bz2','-o',archive]);
const hash=createHash('sha256').update(readFileSync(archive)).digest('hex');
if(hash!=='9c559283e8498d3fe95913c79ca1cb454bb26281ac2b102b41306c7d752765d9') throw Error('Unexpected speech model checksum');
const files=['tokens.txt',...['encoder','decoder','joiner'].flatMap(name=>['.onnx','.int8.onnx'].map(ext=>name+'-epoch-99-avg-1'+ext))];
execFileSync('tar',['-xf',archive,...files.map(file=>model+'/'+file)],{cwd});
