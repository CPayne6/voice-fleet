import { randomUUID } from 'node:crypto';
import { parseCommand, taskStatus, type SessionSelector } from '@fleet/core';
import { managerRequest } from './manual-command';

export interface ControlTransport {
  managerInstruction?(identity:string, message:string):Promise<string>;
  ambiguousProject?(): string;
  prepareCopilotTask?(identity:string,repo:string,branch:string,goal:string):Promise<string>;
  confirmCopilotTask?(identity:string):Promise<string>;
  listEnvironments?(): Promise<string>;
  describeEnvironment?(connector: string): Promise<string>;
  prepareAgent?(identity: string, connector: string, name: string, project: string): Promise<string>;
  confirmAgent?(identity: string, connector: string, name: string): Promise<string>;
  status(task?: number): Promise<string>;
  projects?(): Promise<string>;
  createSession?(requestId: string, name: string, goal: string, project?: string): Promise<string>;
  listSessions?(): Promise<string>;
  sessionStatus?(session: SessionSelector): Promise<string>;
  steerSession?(requestId: string, session: SessionSelector, message: string): Promise<string>;
  listConnectorSessions?(connector: string): Promise<string>;
  connectorSessionStatus?(connector: string, name: string): Promise<string>;
  steerConnectorSession?(requestId: string, connector: string, name: string, message: string, identity?: string): Promise<string>;
  listPlugins?(): Promise<string>;
  describePlugin?(plugin: string): Promise<string>;
  queryPlugin?(plugin: string, action: string, target: string): Promise<string>;
  queue(requestId: string, goal: string, project?: string): Promise<void | string | null>;
  steer?(requestId: string, message: string, task?: number, project?: string): Promise<boolean | string>;
  updates?(mode: 'digest'|'live'|'batch'|'snooze'): string | Promise<string>;
  prepareDigest?(): Promise<{text:string; valid?:()=>Promise<boolean>; delivered:()=>Promise<void>; failed:()=>Promise<void>}>;
}

const connectorUnavailable = 'Connector sessions are unavailable here.';
const pluginsUnavailable = 'Plugins are unavailable here.';

export async function handleTranscript(payload: Uint8Array, control: ControlTransport, interrupt?: () => Promise<void>, identity?:string, managerWake=false): Promise<string | null> {
  if (payload.length > 8192) return null;
  let input: unknown;
  try { input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload)); } catch { return null; }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const data = input as Record<string, unknown>;
  if (data.type !== 'transcript' || typeof data.text !== 'string' || data.text.length > 2200) return null;
  const command = parseCommand(data.text);
  try {
    if (managerWake && identity && control.managerInstruction && command.kind==='unknown' && managerRequest(data.text))
      return await control.managerInstruction(identity,data.text);
    if (command.kind === 'environment-list') return control.listEnvironments ? await control.listEnvironments() : connectorUnavailable;
    if (command.kind === 'environment-describe') return control.describeEnvironment ? await control.describeEnvironment(command.connector) : connectorUnavailable;
    if (command.kind === 'environment-prepare') {
      return identity && control.prepareAgent
        ? await control.prepareAgent(identity, command.connector, command.name, command.project)
        : connectorUnavailable;
    }
    if (command.kind === 'environment-confirm') {
      return identity && control.confirmAgent ? await control.confirmAgent(identity, command.connector, command.name) : connectorUnavailable;
    }
    if(command.kind==='copilot-prepare')return identity&&control.prepareCopilotTask?await control.prepareCopilotTask(identity,command.repo,command.branch,command.goal):'Copilot task preparation is unavailable.';
    if(command.kind==='copilot-confirm')return identity&&control.confirmCopilotTask?await control.confirmCopilotTask(identity):'Copilot task confirmation is unavailable.';
    if (command.kind === 'stop' && interrupt) {
      await interrupt();
      return null;
    }
    if (command.kind === 'ambiguous-project') return control.ambiguousProject ? control.ambiguousProject() : 'Choose a task number or say tell project and its name.';
    if (command.kind === 'projects') return control.projects ? await control.projects() : 'Project list unavailable.';
    if (command.kind === 'plugin-list') return control.listPlugins ? await control.listPlugins() : pluginsUnavailable;
    if (command.kind === 'plugin-describe') {
      return control.describePlugin ? await control.describePlugin(command.plugin) : pluginsUnavailable;
    }
    if (command.kind === 'plugin-query') {
      return control.queryPlugin ? await control.queryPlugin(command.plugin, command.action, command.target) : pluginsUnavailable;
    }
    if (command.kind === 'connector-session-list') {
      return control.listConnectorSessions ? await control.listConnectorSessions(command.connector) : connectorUnavailable;
    }
    if (command.kind === 'connector-session-status') {
      return control.connectorSessionStatus ? await control.connectorSessionStatus(command.connector, command.name) : connectorUnavailable;
    }
    if (command.kind === 'connector-session-steer') {
      return control.steerConnectorSession
        ? await control.steerConnectorSession(randomUUID(), command.connector, command.name, command.message, identity)
        : connectorUnavailable;
    }
    if (command.kind === 'session-start') {
      return control.createSession
        ? await control.createSession(randomUUID(), command.name, command.goal, command.project)
        : 'Named sessions are unavailable here.';
    }
    if (command.kind === 'session-list') return control.listSessions ? await control.listSessions() : 'Named sessions are unavailable here.';
    if (command.kind === 'session-status') return control.sessionStatus ? await control.sessionStatus(command.session) : 'Named sessions are unavailable here.';
    if (command.kind === 'session-steer') {
      return control.steerSession
        ? await control.steerSession(randomUUID(), command.session, command.message)
        : 'Named sessions are unavailable here.';
    }
    if (command.kind === 'status') return await control.status(command.task);
    if (command.kind === 'queue') {
      const response = await control.queue(randomUUID(), command.goal, command.project);
      return response === null ? null : response || 'Job queued.';
    }
    if (command.kind === 'steer' && control.steer) {
      const result = await control.steer(randomUUID(),command.message,command.task,command.project);
      if (typeof result === 'string') return result;
      if (!result) return 'Check the active task number.';
      return command.task === undefined ? 'Instruction sent.' : 'Instruction sent to task '+command.task+'.';
    }
    if (control.updates && (command.kind === 'digest' || command.kind === 'live' || command.kind === 'batch' || command.kind === 'snooze')) return await control.updates(command.kind);
    return 'That command is not supported here.';
  } catch { return 'The control service is unavailable.'; }
}

export function localControl(): ControlTransport {
  const base = 'http://127.0.0.1:3210';
  return {
    async status(task) {
      const response = await fetch(`${base}/api/jobs`);
      if (!response.ok) throw Error('Control request failed');
      const jobs = await response.json() as unknown;
      if (!Array.isArray(jobs)) throw Error('Invalid response');
      if (task !== undefined) return taskStatus(task,jobs);
      return `${jobs.length} jobs in the fleet.`;
    },
    async steer(requestId, message, task, project) {
      if (project !== undefined) return 'Project steering is unavailable in this local transport.';
      const response = await fetch(`${base}/api/jobs`);
      if (!response.ok) throw Error('Control request failed');
      const jobs = await response.json() as Array<{ id: string; status: string; taskNumber:number }>;
      const active = jobs.filter(job => (job.status === 'queued' || job.status === 'running') && (task === undefined || job.taskNumber === task));
      if (active.length !== 1) return false;
      const result = await fetch(`${base}/api/jobs/${encodeURIComponent(active[0].id)}/instructions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId, message }) });
      if (!result.ok) throw Error('Control request failed');
      return true;
    },
    async queue(requestId, goal, project) {
      const response = await fetch(`${base}/api/jobs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId, goal, project }) });
      if (!response.ok) throw Error('Control request failed');
    },
  };
}
