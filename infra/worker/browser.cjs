const fs = require('node:fs/promises');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {tmpdir} = require('node:os');
const origin = 'http://127.0.0.1:4173';
const types = {'.html':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript',
  '.svg':'image/svg+xml','.json':'application/json','.png':'image/png','.jpg':'image/jpeg',
  '.webp':'image/webp','.woff2':'font/woff2','.wasm':'application/wasm'};

function inside(root, file) {
  const rel = path.relative(root,file);
  return !path.isAbsolute(rel) && !rel.split(path.sep).some(part=>part.startsWith('.'));
}

async function check(chromium, directory, selector, launch={}) {
  const cwd = await fs.realpath(process.cwd());
  const root = await fs.realpath(directory);
  if(!inside(cwd,root) || !selector) throw Error('Expected a project directory and visible selector');
  const output = await fs.mkdtemp(path.join(tmpdir(),'fleet-render-'));
  let browser;
  try {
    browser = await chromium.launch({headless:true,...launch});
    for (const [name,width,height] of [['phone',390,844],['desktop',1280,900]]) {
      const page = await browser.newPage({viewport:{width,height},serviceWorkers:'block'});
      page.setDefaultTimeout(8000);
      const errors = new Set();
      page.on('pageerror',()=>errors.add('script error'));
      page.on('console',msg=>{if(msg.type()==='error') errors.add('console error');});
      await page.routeWebSocket('**/*',socket=>socket.close());
      await page.route('**/*',async route=>{
        const url = new URL(route.request().url());
        if(url.origin!==origin || route.request().method()!=='GET') return route.abort();
        try {
          const file = await fs.realpath(path.join(root,decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname)));
          if(!inside(root,file)) throw Error();
          const stat=await fs.stat(file);
          if(!stat.isFile() || stat.size>16*1024*1024) throw Error();
          await route.fulfill({body:await fs.readFile(file),contentType:types[path.extname(file)]||'application/octet-stream'});
        } catch {
          errors.add('missing or invalid asset');
          await route.fulfill({status:404,body:''}).catch(()=>{});
        }
      });
      await page.goto(origin+'/',{timeout:15000});
      await page.locator(selector).first().waitFor({state:'visible'});
      await page.evaluate(()=>document.fonts.ready.then(()=>true));
      if(await page.evaluate(()=>document.documentElement.scrollWidth > innerWidth+1)) errors.add('horizontal overflow');
      await page.screenshot({path:path.join(output,name+'.png'),animations:'disabled'});
      await page.close();
      if(errors.size) throw Error(name+' failed: '+[...errors].join(', '));
    }
    return output;
  } catch (error) {
    await fs.rm(output,{recursive:true,force:true});
    throw error;
  } finally {await browser?.close();}
}
module.exports={check};
if(require.main===module){
  const [directory,selector,...build]=process.argv.slice(2);
  if(build.length) execFileSync(build[0],build.slice(1),{timeout:60000,stdio:'inherit'});
  check(require('playwright-core').chromium,directory,selector)
    .then(output=>console.log('Phone and desktop checks passed. Screenshots in '+output))
    .catch(err=>{console.error(err.message);process.exitCode=1;});
}
