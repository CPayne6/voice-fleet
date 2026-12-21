import { chromium } from 'playwright-core';
import { PGlite } from '@electric-sql/pglite';
import { mkdir } from 'node:fs/promises';
import { createApp } from './main';
import { migrate } from './database';
import { JobStore } from './jobs';

async function check() {
  const db = new PGlite();
  await migrate(sql => db.exec(sql));
  const {app, io} = await createApp(new JobStore(db), undefined, 'fixture');
  await app.listen(0,'127.0.0.1');
  try {
    const browser = await chromium.launch({channel:'chrome', headless:true});
    try {
      const url = await app.getUrl();
      const first = await browser.newPage({viewport:{width:1280,height:900}});
      const second = await browser.newPage({viewport:{width:390,height:844}});
      await mkdir('artifacts',{recursive:true});
      for (const page of [first,second]) {
        page.setDefaultTimeout(8000);
        await page.goto(url);
        await page.locator('.connection.online').waitFor();
        await page.locator('.empty').first().waitFor();
      }
      const goal = 'Check the workspace with a temporary file';
      await second.locator('summary').click();
      await second.getByLabel('Digest',{exact:true}).check();
      await first.locator('textarea').fill(goal);
      await first.locator('.create form button').click();
      await second.getByText(goal,{exact:true}).first().click();
      await second.getByText('Fixture passed',{exact:true}).waitFor();
      await first.getByText(goal,{exact:true}).first().click();
      await first.getByText('Fixture passed',{exact:true}).waitFor();
      await first.getByText('Task 1 is finished.', {exact:true}).waitFor();
      await second.getByRole('button',{name:/queued updates \(1\)/}).click();
      await second.getByText('Task 1 is finished.',{exact:true}).waitFor();
      await second.locator('summary').click();
      for (const page of [first,second]) {
        await page.locator('.evidence').filter({hasText:'Temporary file write and readback'}).waitFor();
        if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw Error('Horizontal overflow');
      }
      // A named instruction must not target a sole unrelated active task.
      const routing = await browser.newPage();
      let instructions = 0;
      await routing.route('**/api/jobs/*/instructions', async route => { instructions++; await route.abort(); });
      await routing.route('**/api/jobs', async route => {
        if (route.request().method() === 'GET') return route.fulfill({json:[{id:'00000000-0000-4000-8000-000000000001',taskNumber:99,goal:'Unrelated task',status:'running',project:'other',createdAt:new Date().toISOString()}]});
        return route.continue();
      });
      await routing.goto(url);
      await routing.getByText('Unrelated task',{exact:true}).waitFor();
      await routing.getByLabel('Type a command').fill('tell project atlas to fix login');
      await routing.getByRole('button',{name:'Send',exact:true}).click();
      await routing.locator('.command-result').getByText('Use the native headset call for named projects.').waitFor();
      if (instructions !== 0) throw Error('Named steering sent an instruction to an unrelated task');
      await routing.close();
      await first.screenshot({path:'artifacts/desktop.png',fullPage:true});
      await second.screenshot({path:'artifacts/mobile.png',fullPage:true});
      console.log('PASS: desktop submitted, mobile received, both rendered fixture result');
    } finally { await browser.close(); }
  } finally { await io.close(); await app.close(); await db.close(); }
}
void check();
