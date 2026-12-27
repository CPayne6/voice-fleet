import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import { posix } from 'node:path';
import { aoeRequest, planSummary, state } from './aoe-connector';
import { normalizeSessionName } from './commands';
import {
  SessionConnectorError, type ConnectorRequestOptions, type ExternalSession,
  type ExternalSessionProgress, type FollowUp, type SessionConnector, type StartSession,
} from './session-connector';

interface Project { name: string; path: string; tool: string }
export interface AoeEnvironmentOptions {
  socketPath: string;
  profile: string;
  projects: readonly Project[];
  allowStart?: boolean;
  allowFollowUp?: boolean;
  stateDirectory: string;
  timeoutMs?: number;
}

function fail(code: SessionConnectorError['code']): never { throw new SessionConnectorError(code); }
const digest = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const label = (value: unknown) => typeof value === 'string' && normalizeSessionName(value) === value;
const pathOk = (value: unknown) => typeof value === 'string' && posix.isAbsolute(value) && !value.endsWith('/') &&
  posix.normalize(value) === value && !/[\u0000-\u001f\\]/.test(value);
const safeId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
function checkMessage({ message, idempotencyKey }: FollowUp) {
  if (typeof message !== 'string' || !message.trim() || message.length > 2000 || /[\u0000-\u001f\u007f\ud800-\udfff]/u.test(message) ||
      typeof idempotencyKey !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(idempotencyKey)) fail('invalid-request');
  if (/^(?:[/!]|(?:y|yes|approve|allow|accept|confirm|grant|authorize|bypass)\b)/i.test(message.trim())) fail('denied');
}

type Row = Record<string, unknown>;
type Visible = { session: ExternalSession; summary?: string };

/** Explicit, project-scoped access to AoE structured sessions over its local owner socket. */
export class AoeEnvironment implements SessionConnector {
  readonly capabilities;
  private readonly config: AoeEnvironmentOptions;
  constructor(options: AoeEnvironmentOptions) {
    const { socketPath, profile, projects, allowStart, allowFollowUp, stateDirectory, timeoutMs = 5000 } = options;
    if (!pathOk(socketPath) || Buffer.byteLength(socketPath) > 103 || !pathOk(stateDirectory) || !safeId(profile) ||
        !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000 ||
        [allowStart, allowFollowUp].some(v => v !== undefined && typeof v !== 'boolean') ||
        !Array.isArray(projects) || !projects.length || projects.length > 100 ||
        projects.some(p => !label(p?.name) || !pathOk(p.path) || !safeId(p.tool)) ||
        new Set(projects.map(p => p.name)).size !== projects.length ||
        new Set(projects.map(p => p.path)).size !== projects.length) fail('invalid-config');
    this.config = { ...options, projects: projects.map(p => ({ ...p })), timeoutMs };
    this.capabilities = Object.freeze({ projects: Object.freeze(projects.map(p => p.name)),
      canStart: allowStart === true, canFollowUp: allowFollowUp === true });
  }

  private async run<T>(opts: ConnectorRequestOptions | undefined, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const timeout = AbortSignal.timeout(this.config.timeoutMs!);
    const signal = opts?.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
    try {
      signal.throwIfAborted();
      const result = await fn(signal);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      if (opts?.signal?.aborted) fail('aborted');
      if (timeout.aborted) fail('timeout');
      if (error instanceof SessionConnectorError) throw error;
      fail('unavailable');
    }
  }

  private match(row: Row) {
    if (row.profile !== this.config.profile || row.view !== 'structured' || row.yolo_mode !== false ||
        row.archived_at != null || row.trashed_at != null || row.ignored_at != null || row.remote_owner != null) return;
    return this.config.projects.find(p => p.path === row.project_path && p.tool === row.tool);
  }

  private async snapshot(signal: AbortSignal) {
    const { epoch, data } = await aoeRequest(this.config.socketPath, signal);
    if (!data || typeof data !== 'object' || !('sessions' in data) || !Array.isArray(data.sessions)) fail('invalid-response');
    const seen = new Set<string>();
    const rows = new Map<string, Visible>();
    const titles = new Set<string>();
    for (const item of data.sessions) {
      const row: Row = item;
      if (!safeId(row?.id) || seen.has(row.id)) fail('invalid-response');
      seen.add(row.id);
      const name = typeof row.title === 'string' && normalizeSessionName(row.title);
      if (!name) continue;
      if (row.profile === this.config.profile) titles.add(name);
      const project = this.match(row);
      if (!project) continue;
      const current = state(row.status);
      if (!current) continue;
      if (!Number.isSafeInteger(row.lifecycle_generation) || typeof row.created_at !== 'string' || !row.created_at) fail('invalid-response');
      const generation = digest(epoch, row.id, row.created_at, row.lifecycle_generation, row.acp_session_id,
        row.profile, row.title, row.tool, row.agent_name, row.project_path);
      const canFollowUp = this.capabilities.canFollowUp && (current === 'idle' || current === 'running') &&
        row.acp_worker_state === 'running' && row.dormant === false && row.lifecycle_reservation == null &&
        typeof row.acp_session_id === 'string' && !!row.acp_session_id.trim() &&
        (row.pending_approvals === undefined || (Array.isArray(row.pending_approvals) && !row.pending_approvals.length));
      rows.set(row.id, { session: { id: row.id, project: project.name, name, generation, state: current, canFollowUp },
        summary: planSummary(row.plan_summary) });
      if (rows.size > 1000) fail('invalid-response');
    }
    return { rows, titles, epoch };
  }

  listSessions(options?: ConnectorRequestOptions): Promise<ExternalSession[]> {
    return this.run(options, async signal => Array.from((await this.snapshot(signal)).rows.values(), v => v.session));
  }

  inspectProgress(sessionId: string, options?: ConnectorRequestOptions): Promise<ExternalSessionProgress> {
    return this.run(options, async signal => {
      const row = (await this.snapshot(signal)).rows.get(sessionId);
      if (!row) fail('not-found');
      const { generation, state, canFollowUp, project } = row.session;
      return { sessionId, generation, state, canFollowUp, project, ...(row.summary && { summary: row.summary }) };
    });
  }

  // Keep a private, empty marker even for uncertain outcomes. Never retry a timed-out mutation.
  private async reserve(key: string) {
    const directory = this.config.stateDirectory;
    const uid = os.userInfo().uid;
    const stat = await fs.lstat(directory);
    if (uid < 0 || !stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o777) !== 0o700 ||
        await fs.realpath(directory) !== directory) fail('denied');
    const requestId = digest(this.config.socketPath, this.config.profile, key);
    try {
      const file = await fs.open(posix.join(directory, requestId), 'wx', 0o600);
      await file.close();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') fail('conflict');
      throw error;
    }
    return requestId;
  }

  startSession(request: StartSession, options?: ConnectorRequestOptions) {
    return this.run(options, async signal => {
      const project = this.config.projects.find(p => p.name === request.project);
      if (!project || !this.capabilities.canStart) fail('denied');
      if (!label(request.name)) fail('invalid-request');
      checkMessage(request);
      const { titles, epoch } = await this.snapshot(signal);
      if (titles.has(request.name)) fail('conflict');
      if (await fs.realpath(project.path) !== project.path || !(await fs.lstat(project.path)).isDirectory()) fail('denied');
      const requestId = await this.reserve(request.idempotencyKey);
      const created = await aoeRequest(this.config.socketPath, signal, { kind: 'start', body: {
        profile: this.config.profile, title: request.name, title_typed: true, path: project.path, tool: project.tool,
        initial_prompt: request.message, idempotency_key: requestId, view: 'structured',
      } });
      const row = created.data as Row;
      if (epoch !== created.epoch || !safeId(row?.id) || this.match(row) !== project || row.title !== request.name ||
          row.idempotency_key !== requestId || row.initial_prompt_error != null || row.status === 'Error') fail('invalid-response');
      return { sessionId: row.id, requestId, idempotencyKey: request.idempotencyKey };
    });
  }

  sendFollowUp(sessionId: string, request: FollowUp, options?: ConnectorRequestOptions) {
    return this.run(options, async signal => {
      if (!this.capabilities.canFollowUp || !request.expectedGeneration) fail('denied');
      checkMessage(request);
      const current = (await this.snapshot(signal)).rows.get(sessionId)?.session;
      if (!current) fail('not-found');
      if (!current.canFollowUp) fail('denied');
      if (current.generation !== request.expectedGeneration) fail('conflict');
      const requestId = await this.reserve(request.idempotencyKey);
      const { data } = await aoeRequest(this.config.socketPath, signal, { kind: 'send', id: sessionId,
        body: { text: request.message, prompt_id: requestId, no_revive: true } });
      const disposition = (data as Row)?.disposition;
      if (disposition === 'replayed') fail('conflict');
      if (disposition !== 'sent' && disposition !== 'steered' && disposition !== 'queued') fail('invalid-response');
      if ((await this.snapshot(signal)).rows.get(sessionId)?.session.generation !== current.generation) fail('conflict');
      return { sessionId, requestId, idempotencyKey: request.idempotencyKey, generation: current.generation };
    });
  }
}
