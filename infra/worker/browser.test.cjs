const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {check}=require('./browser.cjs');
const {chromium}=require(require.resolve('playwright-core',{paths:[path.resolve('apps/control')]}));

test('renders both widths, catches mobile overflow and rejects page errors',async()=>{
  const dir=await fs.mkdtemp(path.resolve('fleet-ui-test-'));
  const run=async html=>{
    await fs.writeFile(path.join(dir,'index.html'),'<main>Test page</main>'+html);
    return check(chromium,dir,'main',{channel:'chrome'});
  };
  try {
    const output=await run('<style>body{margin:0}</style>');
    try {
      for(const name of ['phone','desktop']) assert.ok((await fs.stat(path.join(output,name+'.png'))).size>500);
    } finally {await fs.rm(output,{recursive:true,force:true});}
    await assert.rejects(run('<style>main{width:650px}</style>'),/phone failed: horizontal overflow/);
    await assert.rejects(run('<script>throw Error("fixture")</script>'),/script error/);
  } finally {await fs.rm(dir,{recursive:true,force:true});}
});
