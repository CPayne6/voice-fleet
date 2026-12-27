import { ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { AccessToken } from 'livekit-server-sdk';
import { randomUUID, createHash } from 'node:crypto';
import { destructiveIntent, type Job, type JobStore, type Session } from './jobs';
import type { ApprovalStore } from './approvals';
import type { PairedEvents, PairedEvent } from './paired-events';
import { allowedProject, projectSummary } from './projects';
import { Announcements, normalizeSessionName, taskStatus, type SessionSelector } from '@fleet/core';
import { SessionConnectorError, type ExternalSession, type ExternalSessionState, type SessionConnector } from '@fleet/core/dist/session-connector';
import type { ControlTransport } from '@fleet/voice/dist/commands';
import type { LinkedPlugins } from './plugins';
import type { managerVoice } from './manager-voice';

type Room = Awaited<ReturnType<typeof import('@fleet/voice').joinVoice>>;
type ConnectorVoiceControls = Pick<ControlTransport, 'listConnectorSessions' | 'connectorSessionStatus' | 'steerConnectorSession'
  | 'listEnvironments' | 'describeEnvironment' | 'prepareAgent' | 'confirmAgent'>;
type PendingStart = {
  key: string; name: string; project: string; connector: SessionConnector;
  expires: number; timer: NodeJS.Timeout; confirming?: boolean;
};
type ResolvedConnectorSession = { connector: SessionConnector; session: ExternalSession } | { message: string };

/** Only fixed same-turn result labels are spoken; provider text is never projected. */
export function pairedAnnouncement(event:PairedEvent):string {
  const subject='Session '+event.alias+' on paired';
  if(event.kind==='completed' && event.result==='edit_checked_js') return subject+' finished. Git diff and JavaScript syntax checks passed.';
  if(event.kind==='completed' && event.result==='edit_checked') return subject+' finished. The Git diff check passed.';
  if(event.kind==='failed' && event.result==='edit_unavailable') return subject+' failed. The task or its checks did not complete.';
  const phrases={started:'has started.',progress:'has a progress update.',completed:'has finished.',failed:'has failed. Check the task details.',blocked:'needs your input.'};
  return subject+' '+phrases[event.kind];
}
function safePairedStatus(summary:unknown):string {
  if(typeof summary!=='string') return '';
  const match=/^Workspace edit checked: ([1-8]) file\(s\)\. Git diff check passed\. JavaScript syntax checked: ([0-8]) file\(s\)\.$/.exec(summary);
  if(match && Number(match[2])<=Number(match[1])) return Number(match[2])>0?' The latest Git diff check passed. JavaScript syntax check passed.':' The latest Git diff check passed.';
  if(summary==='Workspace edit or provider request failed. Check the local workspace.') return ' The latest edit or provider request failed.';
  if(summary==='Local task completed.') return ' The latest task completed.';
  if(summary==='Local task failed.') return ' The latest task failed.';
  if(summary==='Local task running.') return ' A task is running.';
  return '';
}

const externalStatus: Record<ExternalSessionState, string> = {
  idle: 'is idle', running: 'is running', waiting: 'is waiting', completed: 'finished',
  failed: 'failed', cancelled: 'was cancelled',
};
export const hostedSessionGuidance = 'Choose an exact session. Say tell session, its name, on paired, to, then your instruction.';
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

function sessionLabel(session: Pick<Session,'sessionNumber'|'name'|'project'>): string {
  return 'Session '+session.sessionNumber+', '+session.name+' for '+projectLabel(session.project)+'.';
}

function visibleSession(session: Session): boolean {
  return normalizeSessionName(session.name) === session.name
    && Number.isSafeInteger(session.sessionNumber) && session.sessionNumber > 0
    && (session.project === null || allowedProject(session.project));
}

function taskBelongsToSession(job: Job, session: Session): boolean {
  return job.taskNumber === session.taskNumber && job.sessionNumber === session.sessionNumber
    && job.sessionName === session.name && job.project === session.project;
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
  private readonly managerVersions = new Map<string,string>();
  private readonly readyPhones = new Set<string>();
  private readonly starts = new Map<string, PendingStart>();
  private readonly preparing = new Map<string, symbol>();
  private clearStart(identity: string) {
    this.preparing.delete(identity);
    clearTimeout(this.starts.get(identity)?.timer);
    this.starts.delete(identity);
  }
  private authorized(identity:string) {
    if ((this.sessions.get(identity) ?? 0) > Date.now()) return true;
    this.sessions.delete(identity);
    this.managerVersions.delete(identity);
    return false;
  }

  constructor(private readonly jobs: JobStore, private readonly notify: () => void, private readonly embedded = false,
    private readonly approvals?: Pick<ApprovalStore,'pending'>,
    private readonly connectors: ReadonlyMap<string, SessionConnector> = new Map(),
    private readonly plugins?: LinkedPlugins,
    private readonly pairedConnector?: (name:string)=>Promise<SessionConnector | undefined>, private readonly pairedEvents?: Pick<PairedEvents,'pending'|'markDelivered'|'release'> & {valid?:(event:PairedEvent,token:string)=>Promise<boolean>;claim?:(event:PairedEvent)=>Promise<string|null>;confirm?:(event:PairedEvent,token:string)=>Promise<boolean>;unclaim?:(event:PairedEvent,token:string)=>Promise<void>}, private readonly hostedOnly = false, private readonly copilotControls?: {prepare:(identity:string,repo:string,branch:string,goal:string)=>Promise<string>;confirm:(identity:string,authorized:()=>boolean)=>Promise<string>},
    private readonly ownerEnvironments?: () => Promise<ReadonlyMap<string, SessionConnector>>,
    private readonly manager?: ReturnType<typeof managerVoice>) {}

  private managerControls(): Pick<ControlTransport,'managerInstruction'> {
    const manager=this.manager;
    if(!this.hostedOnly || !manager) return {};
    return { managerInstruction: async (identity,message) => {
      const version=this.managerVersions.get(identity);
      const active=()=>this.authorized(identity) && this.readyPhones.has(identity) && this.managerVersions.get(identity)===version;
      if(!version || !active()) return 'No voice manager is active for this call. Use a Fleet command.';
      const connection=this.connection;
      const participant=(await connection)?.remoteParticipants.get(identity);
      return manager.send(version,message,active,async (text,valid)=>{
        const room=await connection;
        if(!room?.localParticipant || !participant || !await valid() || !active() ||
           this.connection!==connection || room.remoteParticipants.get(identity)!==participant)
          throw Error('Voice reply unavailable');
        await room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify({type:'response',text})),
          {reliable:true,destination_identities:[identity]});
      });
    }};
  }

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

  private async startNamedSession(id: string, name: string, goal: string, project?: string): Promise<string> {
    if (normalizeSessionName(name) !== name) return 'Choose a short session name.';
    if (project !== undefined && !allowedProject(project)) return 'Unknown project. No session started.';
    if (!goal.trim() || goal.length > 2000) return 'Describe the work for the session.';
    try {
      const job = await this.jobs.createSession(id, name, goal.trim(), project);
      if (job.sessionNumber === undefined || job.sessionName !== name) throw Error('Missing session identity');
      this.notify();
      const label = sessionLabel({sessionNumber:job.sessionNumber,name:job.sessionName,project:job.project});
      if (job.status === 'waiting') return label+' Task '+job.taskNumber+' needs approval. Review it on your phone.';
      return label+' '+await queueAcknowledgement(job, this.embedded, () => this.jobs.runners());
    } catch (error) {
      if (error instanceof ConflictException) return 'That session name is already in use. Choose a new name.';
      throw error;
    }
  }

  private async listNamedSessions(): Promise<string> {
    const sessions = (await this.jobs.listSessions()).filter(visibleSession);
    if (!sessions.length) return 'No sessions found.';
    const summaries = sessions.slice(0, 5).map(session => sessionLabel(session)+' '+taskStatus(session.taskNumber,[session]));
    return summaries.join(' ')+(sessions.length > 5 ? ' There are '+sessions.length+' sessions in total.' : '');
  }

  private async resolveNamedSession(selector: SessionSelector): Promise<Session | undefined> {
    const matches = (await this.jobs.listSessions()).filter(session => visibleSession(session)
      && ('name' in selector ? selector.name === session.name : selector.sessionNumber === session.sessionNumber));
    return matches.length === 1 ? matches[0] : undefined;
  }

  private async checkNamedSession(selector: SessionSelector): Promise<string> {
    const session = await this.resolveNamedSession(selector);
    if (!session) return 'No session matches that name or number.';
    if (session.status === 'waiting') {
      const jobs = await this.jobs.list();
      const job = jobs.find(item => taskBelongsToSession(item, session) && item.status === 'waiting');
      if (!job) return 'Session status changed. Check the session again.';
      const approval = await this.approvalPrompt(job);
      return sessionLabel(session)+' '+(approval?.text ?? 'Task '+session.taskNumber+' has no active approval request.');
    }
    return sessionLabel(session)+' '+taskStatus(session.taskNumber,[session]);
  }

  private async steerNamedSession(id: string, selector: SessionSelector, message: string): Promise<string> {
    const session = await this.resolveNamedSession(selector);
    if (!session) return 'No session matches that name or number. No instruction queued.';
    const label = sessionLabel(session);
    if (session.status !== 'running' && session.status !== 'queued') return label+' There is no queued or running task in this session.';
    const matches = (await this.jobs.list()).filter(job => taskBelongsToSession(job, session) && (job.status === 'queued' || job.status === 'running'));
    if (matches.length !== 1) return label+' There is no queued or running task in this session.';
    try {
      await this.jobs.steer(matches[0].id, id, message);
    } catch (error) {
      if (error instanceof ConflictException || error instanceof NotFoundException) return 'Instruction could not be queued. Check the task status or submit a new task for approval.';
      throw error;
    }
    this.notify();
    return label+' Instruction queued for task '+session.taskNumber+'.';
  }

  private pluginVoiceControls(): Pick<ControlTransport, 'listPlugins' | 'describePlugin' | 'queryPlugin'> {
    return {
      listPlugins: async () => {
        const names = await this.plugins?.names() ?? [];
        if (!names.length) return 'No plugins connected.';
        return 'Plugins: '+names.slice(0, 5).join(', ')+'.'+(names.length > 5 ? ' More plugins are available.' : '');
      },
      describePlugin: async name => {
        try { return await this.plugins?.describe(name) ?? 'Unknown plugin.'; }
        catch { return 'Unknown plugin.'; }
      },
      queryPlugin: async (name, action, target) => {
        try { return await this.plugins?.query(name, action, target) ?? 'That plugin request is unavailable.'; }
        catch { return 'That plugin request is unavailable.'; }
      },
    };
  }

  private connectorVoiceControls(): ConnectorVoiceControls {
    return {
      listEnvironments: async () => {
        const names = [...await this.environments()]
          .filter(([key, connector]) => this.environmentName(key) && connector.capabilities)
          .map(([key]) => key).sort();
        return names.length ? 'Environments: '+names.slice(0,10).join(', ')+'. Say describe environment and its name.'
          : 'No environments available. Try list sessions on paired.';
      },
      describeEnvironment: async key => {
        const connector = await this.environment(key);
        const permissions = connector?.capabilities;
        if (!permissions) return 'Unknown environment.';
        const projects = permissions.projects.filter(name => normalizeSessionName(name) === name);
        return 'Environment '+key+'. '+(projects.length ? 'Projects: '+projects.slice(0,10).join(', ')+'. ' : 'No projects. ')
          +(permissions.canProvision && connector.provisionSession && projects.length ? 'Agent creation allowed.' : 'Agent creation disabled.')
          +' For tasks and status use a paired plugin.';
      },
      prepareAgent: async (identity, key, name, project) => {
        this.clearStart(identity);
        const ticket = Symbol();
        this.preparing.set(identity, ticket);
        const connector = await this.environment(key);
        if (this.preparing.get(identity) !== ticket) return 'Start request cancelled.';
        this.preparing.delete(identity);
        if (!this.authorized(identity) || !connector?.capabilities?.canProvision || !connector.provisionSession ||
            !connector.capabilities.projects.includes(project))
          return 'Cannot start that agent. Check the environment and allowed project.';
        const timer = setTimeout(() => this.clearStart(identity), 30000).unref();
        this.starts.set(identity, { key, name, project, connector, expires: Date.now()+30000, timer });
        return 'Create '+name+' on '+key+' for project '+project+'? Within thirty seconds, say your wake phrase, then confirm start '+name+' on '+key+'.';
      },
      confirmAgent: (identity, key, name) => this.confirmAgent(identity, key, name),
      listConnectorSessions: connector => this.listExternalSessions(connector),
      connectorSessionStatus: (connector, name) => this.checkExternalSession(connector, name),
      steerConnectorSession: (id, connector, name, message, identity) => this.steerExternalSession(id, connector, name, message, identity),
    };
  }

  private async environments(): Promise<ReadonlyMap<string, SessionConnector>> {
    if (!this.hostedOnly) return this.connectors;
    return await this.ownerEnvironments?.() ?? new Map();
  }

  private environmentName(key: string) {
    return key !== 'paired' && (!this.hostedOnly || key !== 'copilot') && normalizeSessionName(key) === key;
  }

  private async environment(key: string) {
    return this.environmentName(key) ? (await this.environments()).get(key) : undefined;
  }

  private async confirmAgent(identity: string, key: string, name: string): Promise<string> {
    const pending = this.starts.get(identity);
    const denied = 'No matching start request. Repeat the full request first.';
    if (!pending || pending.confirming || pending.name !== name || pending.key !== key) return denied;
    const { connector, project } = pending;
    // Consume the confirmation before any asynchronous I/O. Never retry uncertain delivery.
    pending.confirming = true;
    const valid = async () => await this.environment(key) === connector && this.starts.get(identity) === pending
      && this.authorized(identity) && pending.expires > Date.now()
      && connector.capabilities?.canProvision && connector.capabilities.projects.includes(project);
    if (!await valid() || !connector.provisionSession) return denied;
    this.clearStart(identity);
    const idempotencyKey = randomUUID();
    try {
      const receipt = await connector.provisionSession({name, project, idempotencyKey});
      if (receipt.sessionId && receipt.requestId && receipt.idempotencyKey === idempotencyKey &&
          await this.environment(key) === connector && this.authorized(identity))
        return 'Creation accepted for '+name+' on '+key+'. Connection pending. Link the plugin in that agent, then say list sessions on paired.';
    } catch (error) {
      if (error instanceof SessionConnectorError && ['denied','conflict','invalid-request'].includes(error.code))
        return 'The environment rejected this start request.';
    }
    return 'Creation not confirmed. Check the environment before trying again.';
  }

  private sessionVoiceControls(): Pick<ControlTransport,'projects'|'ambiguousProject'|'listSessions'|'sessionStatus'|'steerSession'|'steer'> {
    return {
      projects: async () => this.hostedOnly ? this.listExternalSessions('paired') : projectSummary(),
      ...(this.hostedOnly ? {ambiguousProject: () => hostedSessionGuidance} : {}),
      listSessions: () => this.hostedOnly ? this.listExternalSessions('paired') : this.listNamedSessions(),
      sessionStatus: selector => this.hostedOnly ? Promise.resolve('Choose an exact session. Say check session and its name on paired.') : this.checkNamedSession(selector),
      steerSession: (id, selector, message) => this.hostedOnly ? Promise.resolve(hostedSessionGuidance) : this.steerNamedSession(id, selector, message),
      steer: (id, message, task, project) => this.hostedOnly ? Promise.resolve(hostedSessionGuidance) : steerVoice(this.jobs, this.notify, id, message, task, project),
    };
  }

  private async externalConnector(key: string): Promise<SessionConnector | undefined> {
    if (normalizeSessionName(key) !== key) return undefined;
    const configured = this.hostedOnly ? await this.environment(key) : this.connectors.get(key);
    const paired = await this.pairedConnector?.(key);
    return configured && paired ? undefined : configured ?? paired;
  }

  private async listExternalSessions(key: string): Promise<string> {
    const connector = await this.externalConnector(key);
    if (!connector) return 'Unknown connector.';
    if (connector.capabilities) return 'This environment only creates agents. Say list sessions on paired.';
    try {
      const counts = new Map<string, number>();
      for (const session of await connector.listSessions()) {
        if (normalizeSessionName(session.name) === session.name) counts.set(session.name, (counts.get(session.name) ?? 0) + 1);
      }
      const aliases = [...counts].filter(([, count]) => count === 1).map(([name]) => name).sort();
      if (!aliases.length) return 'No unambiguous session names on '+key+'.';
      return (key === 'paired' && await this.pairedConnector?.(key) ? 'Paired sessions: ' : 'Sessions on '+key+': ')+aliases.slice(0,5).join(', ')+'.'
        +(aliases.length > 5 ? ' More sessions are available.' : '')+(key === 'paired' && await this.pairedConnector?.(key) ? ' Check a session for availability.' : '');
    } catch {
      return 'Could not list sessions on '+key+'.';
    }
  }

  private async resolveExternalSession(key: string, name: string): Promise<ResolvedConnectorSession> {
    const connector = await this.externalConnector(key);
    if (!connector) return { message: 'Unknown connector.' };
    if (connector.capabilities) return { message: 'Use the agent plugin for status or instructions. Say list sessions on paired.' };
    if (normalizeSessionName(name) !== name) return { message: 'Use an exact session name.' };
    try {
      const matches = (await connector.listSessions()).filter(session => session.name === name);
      if (!matches.length) return { message: 'No session named '+name+' on '+key+'.' };
      if (matches.length > 1) return { message: 'Session name '+name+' is ambiguous on '+key+'.' };
      return { connector, session: matches[0] };
    } catch {
      return { message: 'Could not list sessions on '+key+'.' };
    }
  }

  private async checkExternalSession(key: string, name: string): Promise<string> {
    const target = await this.resolveExternalSession(key, name);
    if ('message' in target) return target.message;
    try {
      const progress = await target.connector.inspectProgress(target.session.id);
      if (progress.sessionId !== target.session.id || !Object.hasOwn(externalStatus, progress.state) ||
          (key === 'paired' && target.session.generation && progress.generation !== target.session.generation)) {
        return 'Could not check session '+name+' on '+key+'.';
      }
      const readOnly = !target.session.canFollowUp || !progress.canFollowUp;
      const summary = progress.summary && progress.summary.length <= 500 && await this.pairedConnector?.(key) ? (key==='paired' ? safePairedStatus(progress.summary) || ' Response: '+progress.summary : ' Response: '+progress.summary) : '';
      return 'Session '+name+' on '+key+' '+externalStatus[progress.state]+'.'+(readOnly ? ' Follow-ups are disabled.' : '')+summary;
    } catch {
      return 'Could not check session '+name+' on '+key+'.';
    }
  }

  private async steerExternalSession(id: string, key: string, name: string, message: string, identity?: string): Promise<string> {
    if (!message.trim() || message.length > 2000 || destructiveIntent(message)) {
      return 'This instruction cannot be sent as a connector follow-up.';
    }
    const target = await this.resolveExternalSession(key, name);
    if ('message' in target) return target.message;
    const { connector, session } = target;
    if (!session.canFollowUp) return 'Follow-ups are disabled for '+name+' on '+key+'.';
    try {
      const progress = await connector.inspectProgress(session.id);
      if (progress.sessionId !== session.id) return 'Could not check session '+name+' on '+key+'.';
      if (key === 'paired' && session.generation && progress.generation !== session.generation)
        return 'Session changed. Check the session before sending again.';
      if (!progress.canFollowUp) return 'Follow-ups are disabled for '+name+' on '+key+'.';
      if (progress.state !== 'running')
        return 'Session '+name+' on '+key+' is not running.';
    } catch {
      return 'Could not check session '+name+' on '+key+'.';
    }
    if (identity && !this.authorized(identity))
      return 'Follow-ups are disabled for '+name+' on '+key+'.';
    const unconfirmed = 'Delivery could not be confirmed. Check session '+name+' on '+key+' before sending again.';
    try {
      const receipt = await connector.sendFollowUp(session.id, { message: message.trim(), idempotencyKey: id,
        ...(key === 'paired' && session.generation ? {expectedGeneration:session.generation} : {}) });
      if (receipt.sessionId !== session.id || receipt.idempotencyKey !== id ||
          (key === 'paired' && session.generation && receipt.generation !== session.generation)) return unconfirmed;
      if ('response' in receipt && typeof receipt.response === 'string' && receipt.response.trim() && receipt.response.length <= 500) return 'Response from '+name+' on '+key+': '+receipt.response;
      return 'Instruction accepted for '+name+' on '+key+'.';
    } catch (error) {
      if (error instanceof SessionConnectorError && (error.code === 'denied' || error.code === 'not-found' || error.code === 'invalid-request')) {
        return 'The connector rejected the follow-up for '+name+' on '+key+'.';
      }
      return unconfirmed;
    }
  }

  /** Actual status and update callbacks, shared with hardware-free integration tests. */
  statusVoiceControls(): Pick<ControlTransport,'status'|'updates'> {
    return {
      status: async task => {
        if (this.hostedOnly) {
          if (task !== undefined) return 'Numbered tasks are unavailable here. Say check session, its name, on paired.';
          return (await this.listExternalSessions('paired'))+' Say check session, its name, on paired for details.';
        }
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
        if (mode === 'digest') return this.digestUpdates();
        if (mode === 'snooze') { this.updates.snooze(); return 'Routine updates paused for fifteen minutes.'; }
        this.updates.mode = mode === 'batch' ? 'digest' : 'live';
        return this.updates.mode === 'digest' ? 'Digest mode.' : 'Live mode.';
      },
    };
  }

  async issue(expiresAt = Date.now()+86400000) {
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
        ...this.statusVoiceControls(),
        ...(this.hostedOnly ? {prepareDigest:()=>this.prepareHostedDigest()} : {}),
        ...this.sessionVoiceControls(),
        ...this.connectorVoiceControls(),
        ...this.managerControls(),
        prepareCopilotTask: (identity,repo,branch,goal) => this.authorized(identity)&&this.copilotControls ? this.copilotControls.prepare(identity,repo,branch,goal) : Promise.resolve('Copilot task preparation is unavailable.'),
        confirmCopilotTask: identity => this.authorized(identity)&&this.copilotControls ? this.copilotControls.confirm(identity,()=>this.authorized(identity)) : Promise.resolve('Copilot task confirmation is unavailable.'),
        ...this.pluginVoiceControls(),
        createSession: (id, name, goal, project) => this.startNamedSession(id, name, goal, project),
        queue: async (id, goal, project) => {
          if(this.hostedOnly) return hostedSessionGuidance;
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
      }, identity=>this.authorized(identity), (identity,ready)=>{
        if(ready) this.readyPhones.add(identity);
        else { this.readyPhones.delete(identity); this.clearStart(identity); }
      });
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
    const identity = 'phone-tap-'+randomUUID();
    const jwt = await token(identity,false);
    const version = await this.manager?.version();
    if (!Number.isSafeInteger(expiresAt) || expiresAt<=Date.now()) throw new ServiceUnavailableException('Voice session expired');
    if(version) this.managerVersions.set(identity,version);
    this.sessions.set(identity,expiresAt);
    return {url,readyProbe:true,expiresAt,token:jwt};
  }

  private async prepareHostedDigest() {
    const claims:Array<{event:PairedEvent;token:string}>=[];
    const store=this.pairedEvents;
    try {
      if(store?.claim) for(const event of await store.pending()) {
        if(claims.length>=3) break;
        const token=await store.claim(event);
        if(token) claims.push({event,token});
      }
    } catch(error) {
      await Promise.all(claims.map(({event,token})=>store?.unclaim?.(event,token)));
      throw error;
    }
    return {
      text:claims.map(({event})=>pairedAnnouncement(event)).join(' ') || 'No pending updates.',
      valid:async()=>{for(const {event,token} of claims) if(!await store?.valid?.(event,token)) return false; return true;},
      delivered:async()=>{for(const {event,token} of claims) await store?.confirm?.(event,token);},
      failed:async()=>{for(const {event,token} of claims) await store?.unclaim?.(event,token);},
    };
  }
  private async digestUpdates(): Promise<string> {
    const messages=this.updates.drain();
    if (this.pairedEvents && messages.length < 3) {
      for (const event of await this.pairedEvents.pending()) {
        if (messages.length >= 3) break;
        if (!await this.pairedEvents.markDelivered(event)) continue;
        messages.push(pairedAnnouncement(event));
      }
    }
    return messages.join(' ') || 'No pending updates.';
  }
  private async deliverPairedEvents(room: Room) {
    if (!this.pairedEvents) return;
    const store=this.pairedEvents;
    const sender=room.localParticipant;
    const targets=[...room.remoteParticipants.values()].map(p=>p.identity).filter(id=>this.authorized(id) && (!this.hostedOnly || this.readyPhones.has(id)));
    if (!sender || !targets.length) return;
    for (const event of await store.pending()) {
      if (event.kind !== 'blocked' && !this.updates.routineAllowed()) continue;
      const token=store.claim ? await store.claim(event) : null;
      if (store.claim ? !token : !await store.markDelivered(event)) continue;
      const id='paired-event:'+event.sequence;
      const policyMessage=this.updates.receive({id,task:'paired:'+event.pairingId,subject:'Session '+event.alias+' on paired',kind:event.kind});
      const message=policyMessage ? pairedAnnouncement(event) : null;
      if (message) {
        try {
          const live=targets.filter(id=>this.authorized(id) && (!this.hostedOnly || this.readyPhones.has(id)) && room.remoteParticipants.has(id));
          if (!live.length) throw Error('No active voice session');
          if(token && store.valid && !await store.valid(event,token)) throw Error('Event no longer authorized');
          const eventId=token?createHash('sha256').update(event.pairingId+'\0'+event.sequence).digest('hex'):undefined;
          await sender.publishData(new TextEncoder().encode(JSON.stringify({type:'response',proactive:true,text:message,...(eventId?{eventId}: {})})),{reliable:true,destination_identities:live});
        } catch { this.updates.deliveryFailed(id); if(token && store.unclaim) await store.unclaim(event,token); else await store.release(event); continue; }
      }
      if(token && store.confirm) {
        let confirmed=false;
        try { confirmed=await store.confirm(event,token); }
        finally { if(!confirmed) this.updates.deliveryFailed(id); }
      }
    }
  }

  private async announceChanges(room: Room) {
    if (this.checking) return;
    this.checking = true;
    try {
      const targets = [...room.remoteParticipants.values()].map(p => p.identity).filter(id => this.authorized(id));
      const sender = room.localParticipant;
      if (!targets.length || !sender) return;
      await this.deliverPairedEvents(room);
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
    this.sessions.clear();
    this.managerVersions.clear();
    this.preparing.clear();
    for (const identity of this.starts.keys()) this.clearStart(identity);
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    const room = await this.connection?.catch(() => undefined);
    await room?.disconnect();
  }
}
