'use strict';
// Opt-in external-consumer check; packs and installs locally without the registry.
const {execFileSync}=require('node:child_process');
const {mkdtempSync,rmSync,writeFileSync,copyFileSync,existsSync,realpathSync}=require('node:fs');
const {join,resolve,dirname}=require('node:path');
const root=resolve(__dirname,'../..');
const npmCommand=execFileSync(process.platform==='win32'?'where.exe':'which',['npm'],{encoding:'utf8'}).trim().split(/\r?\n/)[0];
const npmCandidates=[join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js'),join(dirname(npmCommand),'node_modules','npm','bin','npm-cli.js'),realpathSync(npmCommand)];
const npm=npmCandidates.find(path=>existsSync(path)&&path.endsWith('.js'));
if(!npm)throw Error('npm CLI unavailable');
const tempRoot=join(root,'artifacts');require('node:fs').mkdirSync(tempRoot,{recursive:true});
const dir=mkdtempSync(join(tempRoot,'sdk-consumer-'));
const tsc=resolve(root,'node_modules/typescript/bin/tsc');
const env={...process.env,npm_config_cache:join(dir,'npm-cache'),npm_config_audit:'false',npm_config_fund:'false'};
const run=(script,args,cwd)=>execFileSync(process.execPath,[script,...args],{cwd,env,stdio:'inherit',timeout:60000,windowsHide:true});
try{
 const packagePath=resolve(process.env.FLEET_SDK_CHECK_PACKAGE || join(root,'packages/agent-sdk'));
 const version=JSON.parse(require('node:fs').readFileSync(join(packagePath,'package.json'),'utf8').replace(/^\uFEFF/,'' )).version;
 if(!/^\d+\.\d+\.\d+$/.test(version))throw Error('Unsupported SDK version');
 run(npm,['pack',packagePath,'--offline','--ignore-scripts','--pack-destination',dir],dir);
 writeFileSync(join(dir,'package.json'),JSON.stringify({name:'fleet-sdk-local-consumer',private:true,type:'commonjs'}));
 run(npm,['install','./fleet-agent-sdk-'+version+'.tgz','--offline','--ignore-scripts','--no-audit','--no-fund','--package-lock=false'],dir);
 copyFileSync(join(__dirname,'consumer.ts'),join(dir,'consumer.ts'));
 // Refer to Node's process structurally, without importing workspace type packages.
 writeFileSync(join(dir,'globals.d.ts'),"declare const process: { exitCode?: number };\n");
 writeFileSync(join(dir,'tsconfig.json'),JSON.stringify({compilerOptions:{strict:true,module:'NodeNext',moduleResolution:'NodeNext',target:'ES2022',lib:['ES2022','DOM'],types:[],outDir:'out'},files:['consumer.ts','globals.d.ts']}));
 for(const type of ['commonjs','module']){
  writeFileSync(join(dir,'package.json'),JSON.stringify({name:'fleet-sdk-local-consumer',private:true,type}));
  rmSync(join(dir,'out'),{recursive:true,force:true});
  run(tsc,['--project','tsconfig.json'],dir);
  run(join(dir,'out','consumer.js'),[],dir);
 }
}finally{rmSync(dir,{recursive:true,force:true,maxRetries:3});}
