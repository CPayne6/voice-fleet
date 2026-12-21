import { ServiceUnavailableException } from '@nestjs/common';
import { AccessToken } from 'livekit-server-sdk';
import { randomUUID } from 'node:crypto';
import type { Job, JobStore } from './jobs';
import type { ApprovalStore } from './approvals';
import { allowedProject, projectSummary } from './projects';
import { Announcements, taskStatus } from '@fleet/core';

type Room = Awaited<ReturnType<typeof import('@fleet/voice').joinVoice>>;
export async function queueAcknowledgement(job: Job, embedded: boolean, runners: () => Promise<unknown[]>): Promise<string> {
  const online = embedded || (await runners().catch(() => [])).length > 0;
  return 'Task '+job.taskNumber+' queued'+(job.project ? ' for '+job.project : '')+'.'+(online ? '' : ' No runner is reporting in yet.');
}

export async function steerVoice(jobs: Pick<JobStore, 'list' | 'steer'>, notify: () => void,
  id: string, message: string, task?: number, project?: string): Promise<boolean | string> {
  if (message.length > 2000) return false;
  if (project !== undefined && !allowedProject(project)) return 'Unknown project. No instruction sent.';
  const active = (await jobs.list()).filter(job => ['queued','running'].includes(job.status)
    && (task === undefined || job.taskNumber === task) && (project === undefined || job.project === project));
  if (project !== undefined && !active.length) return 'No active task for project '+project+'. No instruction sent.';
  if (project !== undefined && active.length > 1) {
    const numbers = active.map(job => job.taskNumber).sort((a,b) => a-b);
    return 'Project '+project+' has '+numbers.length+' active tasks: '+numbers.slice(0,5).join(', ')+(numbers.length > 5 ? ', and others' : '')+'. Repeat the instruction with a task number.';
  }
  if (active.length !== 1) return false;
  await jobs.steer(active[0].id, id, message);
  notify();
  return project === undefined ? true : 'Instruction sent to task '+active[0].taskNumber+' for project '+project+'.';
}

function projectLabel(project: string | null | undefined): string {
  if (project == null) return 'default project';
  return allowedProject(project) ? 'project '+project : 'project unavailable';
}

export function activeStatus(jobs: ReadonlyArray<Pick<Job,'taskNumber'|'status'|'project'>>): string | null {
  const active = jobs.filter(job => ['queued','running','waiting'].includes(job.status));
  if (!active.length) return null;
  const lines = active.slice(0,5).map(job => 'Task '+job.taskNumber+' for '+projectLabel(job.project)+' is '+job.status+'.');
  if (active.length > 5) lines.push('There are '+active.length+' active tasks in total.');
  return lines.join(' ');
}
export class VoiceRoom {
  private connection?: Promise<Room>;
  private timer?: ReturnType<typeof setInterval>;
  private states = new Map<string, string>();
  private initialized = false;
  private checking = false;
  private readonly updates = new Announcements();
  private readonly roomName = 'fleet-' + randomUUID();
  private readonly sessions = new Map<string,number>();
  private authorized(identity:string) {
    if ((this.sessions.get(identity) ?? 0) > Date.now()) return true;
    this.sessions.delete(identity);
    return false;
  }

  constructor(private readonly jobs: JobStore, private readonly notify: () => void, private readonly embedded = false,
    private readonly approvals?: Pick<ApprovalStore,'pending'>) {}

  private async approvalPrompt(job: Job, pending?: ReturnType<ApprovalStore['pending']>) {
    const approval = (await (pending ?? this.approvals?.pending()))?.find(item => item.jobId === job.id);
    if (this.approvals && !approval) return null;
    // Only speak known operation categories, never free-form approval text.
    const operation = new Map([
      ['Force-push repository changes','a force push'],
      ['Delete a repository','repository deletion'],
      ['Delete or drop a database','database deletion']
    ]).get(approval?.operation ?? '');
    const reason = operation ? ' for '+operation : '';
    return { id:approval?.id ?? job.id+':approval',
      text:'Task '+job.taskNumber+' needs approval'+reason+'. Review it on your phone.' };
  }

  async issue(tapOnly = false, expiresAt = Date.now()+86400000) {
    const { LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret, LIVEKIT_URL: url,
      LIVEKIT_INTERNAL_URL: internal, FLEET_LOCAL_STT: speech } = process.env;
    if (!key || !secret || !url?.startsWith('wss://') || !internal || speech !== '1') {
      throw new ServiceUnavailableException('Voice is not configured');
    }
    const token = async (identity: string, agent: boolean) => {
      const grant = new AccessToken(key, secret, {identity, ttl:'10m'});
      grant.addGrant({roomJoin:true,room:this.roomName,canSubscribe:agent,canPublish:!agent,canPublishData:true});
      return grant.toJwt();
    };
    const connect = async () => {
      const { joinVoice, RoomEvent } = await import('@fleet/voice');
      const room = await joinVoice(internal, await token('voice-agent',true), {
        status: async task => {
          const jobs = await this.jobs.list();
          if (task !== undefined) {
            const job = jobs.find(item => item.taskNumber === task);
            if (job?.status === 'waiting') return ((await this.approvalPrompt(job))?.text ?? 'Task '+task+' has no active approval request.')+' '+projectLabel(job.project)+'.';
            return taskStatus(task,jobs)+(job ? ' '+projectLabel(job.project)+'.' : '');
          }
          const counts = new Map<string,number>();
          for (const job of jobs) counts.set(job.status, (counts.get(job.status) ?? 0)+1);
          const active = activeStatus(jobs);
          if (active) return active;
          return Array.from(counts, ([state,n]) => n+' '+state).join(', ') || 'No jobs yet.';
        },
        updates: mode => {
          if (mode === 'digest') return this.updates.drain().join(' ') || 'No pending updates.';
          if (mode === 'snooze') { this.updates.snooze(); return 'Routine updates paused for fifteen minutes.'; }
          this.updates.mode = mode === 'batch' ? 'digest' : 'live';
          return this.updates.mode === 'digest' ? 'Digest mode.' : 'Live mode.';
        },
        projects: async () => projectSummary(),
        queue: async (id, goal, project) => {
          if (project !== undefined && !allowedProject(project)) return 'Unknown project. No task queued.';
          if (!goal.trim() || goal.length > 2000) throw Error('Invalid task');
          const job = await this.jobs.create(id, goal.trim(), project);
          this.notify();
          if (job.status === 'waiting') {
            // Deliver through the same retryable path as non-voice approval requests.
            const current = await this.connection;
            if (current) await this.announceChanges(current);
            return null;
          }
          return queueAcknowledgement(job, this.embedded, () => this.jobs.runners());
        },
        steer: (id, message, task, project) => steerVoice(this.jobs, this.notify, id, message, task, project),
      }, identity=>this.authorized(identity));
      if (!this.initialized) {
        const initial = await this.jobs.list();
        this.states = new Map(initial.filter(job => !['waiting','blocked'].includes(job.status)).map(job => [job.id, job.status]));
        this.initialized = true;
      }
      this.timer = setInterval(() => { void this.announceChanges(room); }, 2000);
      this.timer.unref();
      room.once(RoomEvent.Disconnected, () => {
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
        this.connection = undefined;
      });
      return room;
    };
    const pending = this.connection ??= connect();
    try { await pending; }
    catch {
      if (pending === this.connection) this.connection = undefined;
      throw new ServiceUnavailableException('Voice service unavailable');
    }
    for (const id of this.sessions.keys()) this.authorized(id);
    const identity = (tapOnly ? 'phone-tap-' : 'phone-')+randomUUID();
    const jwt = await token(identity,false);
    if (!Number.isSafeInteger(expiresAt) || expiresAt<=Date.now()) throw new ServiceUnavailableException('Voice session expired');
    this.sessions.set(identity,expiresAt);
    return {url,readyProbe:true,expiresAt,token:jwt};
  }

  private async announceChanges(room: Room) {
    if (this.checking) return;
    this.checking = true;
    try {
      const targets = [...room.remoteParticipants.values()].map(p => p.identity).filter(id => this.authorized(id));
      const sender = room.localParticipant;
      if (!targets.length || !sender) return;
      const jobs = await this.jobs.list();
      let pending: ReturnType<ApprovalStore['pending']> | undefined;
      for (const job of jobs) {
        const previous = this.states.get(job.id);
        if (previous === job.status && job.status !== 'waiting') continue;
        const kind = job.status === 'waiting' ? 'approval' : job.status;
        if (kind === 'running' && this.updates.routineAllowed()) {
          const live = targets.filter(id=>this.authorized(id));
          if (live.length) await sender.publishData(new TextEncoder().encode(JSON.stringify({type:'started',task:job.taskNumber})),
            {reliable:true,destination_identities:live}).catch(()=>{});
        }
        if (kind !== 'completed' && kind !== 'failed' && kind !== 'cancelled' && kind !== 'approval' && kind !== 'blocked') {
          this.states.set(job.id, job.status);
          continue;
        }
        const evidence = kind === 'completed' || kind === 'failed'
          ? (await this.jobs.history(job.id).catch(()=>[])).reverse().find(event=>event.evidence)?.evidence
          : undefined;
        const result = evidence?.outcome===kind ? {
          saved:evidence.changes==='retained',
          checkPassed:evidence.checks.includes('Repository check passed'),
          checkFailed:evidence.checks.includes('Repository check failed'),
          fixture:evidence.provider==='fixture'
        } : undefined;
        const prompt = kind === 'approval' ? await this.approvalPrompt(job, pending ??= this.approvals?.pending()) : null;
        if (kind === 'approval' && (!prompt || this.states.get(job.id) === prompt.id)) continue;
        const id = prompt?.id ?? job.id+':'+kind;
        const announcement = this.updates.receive({id,task:job.taskNumber,kind,result});
        const text = announcement && (prompt?.text ?? announcement);
        if (text) {
          try {
            const live = targets.filter(id => this.authorized(id));
            if (!live.length) throw Error('No active voice session');
            await sender.publishData(new TextEncoder().encode(JSON.stringify({type: 'response', proactive:true, text})), {reliable: true, destination_identities: live});
          } catch {
            this.updates.deliveryFailed(id);
            continue;
          }
        }
        this.states.set(job.id, prompt?.id ?? job.status);
      }
    } catch { console.error('Voice update unavailable'); }
    finally { this.checking = false; }
  }

  async close() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    const room = await this.connection?.catch(() => undefined);
    await room?.disconnect();
  }
}
