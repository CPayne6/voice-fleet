import { chromium } from 'playwright-core';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from './main';
import { migrate } from './database';
import { JobStore } from './jobs';
import { ApprovalStore } from './approvals';

async function check() {
  const db = new PGlite();
  await migrate(sql => db.exec(sql));
  const { app, io } = await createApp(new JobStore(db), undefined, 'fixture', new ApprovalStore(db));
  await app.listen(0, '127.0.0.1');
  try {
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
      const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
      page.setDefaultTimeout(8000);
      await page.addInitScript(() => {
        const state = { active: null as any, starts: 0 };
        class FakeRecognition {
          static async available() { return 'available'; }
          processLocally = false; lang = ''; continuous = false; interimResults = false;
          onresult: ((event: any) => void) | null = null;
          onend: (() => void) | null = null;
          onerror: ((event: any) => void) | null = null;
          start() { state.active = this; state.starts++; }
          abort() { if (state.active === this) state.active = null; }
        }
        (window as any).SpeechRecognition = FakeRecognition;
        (window as any).__speech = state;
        (window as any).__say = (text: string) => {
          const active = state.active;
          if (!active) throw new Error('No active recognition cycle');
          state.active = null;
          active.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: text }, isFinal: true }] });
          setTimeout(() => active.onend?.(), 0);
        };
      });
      const url = await app.getUrl();
      await page.goto(url);
      await page.locator('.connection.online').waitFor();
      await page.locator('.tools > summary').click();
      await page.getByLabel('Continuous listening').check();
      await page.getByRole('button', { name: 'Start microphone' }).click();
      const say = async (text: string) => {
        await page.waitForFunction(() => !!(window as any).__speech.active);
        await page.evaluate(value => (window as any).__say(value), text);
      };
      const startMicrophone = () => page.getByRole('button', { name: 'Start microphone' }).click();
      const send = () => page.getByRole('button', { name: 'Send', exact: true }).click();
      const draftReady = () => page.getByText('Draft ready. Review and tap Send.', { exact: true }).waitFor();
      await say('queue job Unrelated');
      await page.waitForFunction(() => (window as any).__speech.starts >= 2);
      let jobs = await (await page.request.get(`${url}/api/jobs`)).json() as Array<{goal: string}>;
      if (jobs.length) throw new Error('Unrelated speech queued a job');
      await say('Fleet, check status');
      await draftReady();
      await send();
      await page.locator('.command-result').filter({hasText:'No jobs yet.'}).waitFor();
      await startMicrophone();
      await say('Fleet');
      await page.waitForFunction(() => (window as any).__speech.starts >= 4);
      await say('queue job Voice test');
      await draftReady();
      jobs = await (await page.request.get(url + '/api/jobs')).json();
      if (jobs.length) throw new Error('Dictation queued a job before Send');
      await send();
      await page.getByRole('button', { name: /Voice test/ }).waitFor();
      jobs = await (await page.request.get(`${url}/api/jobs`)).json() as Array<{goal: string}>;
      if (jobs.length !== 1 || jobs[0].goal !== 'Voice test') throw new Error('Voice command did not create exactly one expected job');
      const voiceTask = page.getByRole('button', { name: /Voice test/ });
      await voiceTask.locator('.status-running').waitFor();
      await startMicrophone();
      await say('Fleet, tell the agent check the second case');
      await draftReady();
      await send();
      await voiceTask.click();
      await page.getByText('Follow-up verified in same workspace',{exact:true}).waitFor();
      const completed = await (await page.request.get(url+'/api/jobs')).json();
      if (completed.length !== 1 || completed[0].status !== 'completed') throw Error('Steering spawned or lost the original job');
      const history = await (await page.request.get(url+'/api/jobs/'+completed[0].id+'/events')).json();
      if (history.map((e:{kind:string})=>e.kind).join() !== 'queued,running,instruction,completed') throw Error('Unexpected steering history');
      await startMicrophone();
      await page.getByRole('button', { name: 'Stop listening' }).click();
      const starts = await page.evaluate(() => (window as any).__speech.starts as number);
      await page.waitForTimeout(300);
      if (await page.evaluate(() => (window as any).__speech.starts) !== starts) throw new Error('Recognition restarted after stop');
      await page.getByLabel('Type a command').fill('check status');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.locator('.command-result').waitFor();
      if (!(await page.locator('.command-result').innerText()).match(/queued|running|completed/)) throw new Error('Typed fallback did not report job status');
      type Approval = { id: string; jobId: string; operation: string };
      const sample = async (): Promise<Approval> => {
        const response = await page.request.post(`${url}/api/approvals/sample`, { data: {} });
        if (!response.ok()) throw new Error(`Sample approval failed: ${response.status()}`);
        return await response.json() as Approval;
      };
      const pending = async (): Promise<Approval[]> => {
        const response = await page.request.get(`${url}/api/approvals`);
        const data: unknown = await response.json();
        if (!response.ok() || !Array.isArray(data)) throw new Error('Approvals API did not return an array');
        return data as Approval[];
      };
      const approvalCard = async (jobId: string) => {
        const taskList = await (await page.request.get(url+'/api/jobs')).json() as Array<{id:string; taskNumber:number}>;
        const task = taskList.find(job => job.id === jobId);
        if (!task) throw new Error('Approval task was not listed');
        return page.locator('.approval-item').filter({ has: page.getByText('Task #' + task.taskNumber, {exact:true}) });
      };
      const first = await sample();
      await page.getByRole('button', { name: 'Start microphone' }).click();
      await say('Fleet, approve');
      await draftReady();
      await send();
      await page.locator('.command-result').filter({ hasNotText: 'Draft ready.' }).waitFor();
      if (!(await pending()).some(item => item.id === first.id)) throw new Error('Voice approval authorized a request');
      const firstCard = await approvalCard(first.jobId);
      await firstCard.getByRole('button', { name: 'Review approval' }).click();
      await firstCard.getByRole('button', { name: 'Confirm approval' }).waitFor();
      if (!(await pending()).some(item => item.id === first.id)) throw new Error('Review alone authorized the request');
      await firstCard.getByRole('button', { name: 'Confirm approval' }).click();
      await firstCard.waitFor({ state: 'detached' });
      const retry = await page.request.post(`${url}/api/approvals/${first.id}`, { data: { decision: 'approved' } });
      if (retry.status() !== 409) throw new Error(`Repeated approval returned ${retry.status()}, expected 409`);
      const second = await sample();
      const secondCard = await approvalCard(second.jobId);
      await secondCard.getByRole('button', { name: 'Deny' }).click();
      await secondCard.waitFor({ state: 'detached' });
      const afterDeny = await (await page.request.get(`${url}/api/jobs`)).json() as Array<{ id: string; status: string }>;
      if (!afterDeny.some(job => job.id === second.jobId && job.status === 'cancelled')) throw new Error('Denied job was not cancelled');
      await page.getByLabel('Continuous listening').uncheck();
      await page.getByRole('button', { name: 'Start microphone' }).click();
      await say('check status');
      await page.getByRole('button', { name: 'Start microphone' }).waitFor();
      await page.getByLabel('Continuous listening').check();
      await page.getByLabel('Wake phrase').fill('Computer');
      await page.getByRole('button', { name: 'Start microphone' }).click();
      await say('Computer, check status');
      await draftReady();
      await send();
      console.log('PASS: simulated speech, approval decisions, custom wake phrase, and typed fallback');
    } finally { await browser.close(); }
  } finally { await io.close(); await app.close(); await db.close(); }
}
void check();

