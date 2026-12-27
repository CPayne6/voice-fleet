import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import { posix } from 'node:path';
import { aoeRequest } from './aoe-connector';
import { normalizeSessionName } from './commands';
import {
  SessionConnectorError, type ConnectorRequestOptions, type ExternalSession,
  type ExternalSessionProgress, type FollowUp, type SessionConnector, type ProvisionSession, checkProvision,
} from './session-connector';

interface Project { name: string; path: string; tool: string }
export interface AoeEnvironmentOptions {
  socketPath: string;
  profile: string;
  projects: readonly Project[];
  allowProvision?: boolean;
  stateDirectory: string;
  timeoutMs?: number;
}

function fail(code: SessionConnectorError['code']): never { throw new SessionConnectorError(code); }
const digest = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const label = (value: unknown) => typeof value === 'string' && normalizeSessionName(value) === value;
const pathOk = (value: unknown) => typeof value === 'string' && posix.isAbsolute(value) && !value.endsWith('/') &&
  posix.normalize(value) === value && !/[\u0000-\u001f\\]/.test(value);
const safeId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
type Row = Record<string, unknown>;

/** Explicit, project-scoped access to AoE structured sessions over its local owner socket. */
export class AoeEnvironment implements SessionConnector {
  readonly capabilities;
  private readonly config: AoeEnvironmentOptions;
  constructor(options: AoeEnvironmentOptions) {
    const { socketPath, profile, projects, allowProvision = false, stateDirectory, timeoutMs = 5000 } = options;
    if (!pathOk(socketPath) || Buffer.byteLength(socketPath) > 103 || !pathOk(stateDirectory) || !safeId(profile) ||
        !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000 ||
        typeof allowProvision !== 'boolean' || 'allowStart' in options || 'allowFollowUp' in options ||
        !Array.isArray(projects) || !projects.length || projects.length > 100 ||
        projects.some(p => !label(p?.name) || !pathOk(p.path) || !safeId(p.tool)) ||
        new Set(projects.map(p => p.name)).size !== projects.length ||
        new Set(projects.map(p => p.path)).size !== projects.length) fail('invalid-config');
    this.config = { ...options, projects: projects.map(p => ({ ...p })), timeoutMs };
    this.capabilities = Object.freeze({ projects: Object.freeze(projects.map(p => p.name)),
      canProvision: allowProvision, canStart: false, canFollowUp: false });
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
    const titles = new Set<string>();
    for (const row of data.sessions) {
      if (!safeId(row?.id)) fail('invalid-response');
      if (row.profile === this.config.profile && typeof row.title === 'string') {
        const title = normalizeSessionName(row.title);
        if (title) titles.add(title);
      }
    }
    return { titles, epoch };
  }

  // Status and follow-ups belong to a separate, approved agent connection.
  async listSessions(_options?: ConnectorRequestOptions): Promise<ExternalSession[]> { fail('denied'); }

  async inspectProgress(_sessionId: string, _options?: ConnectorRequestOptions): Promise<ExternalSessionProgress> {
    fail('denied');
  }

  async sendFollowUp(_sessionId: string, _request: FollowUp, _options?: ConnectorRequestOptions): Promise<never> {
    fail('denied');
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

  provisionSession(input: ProvisionSession, options?: ConnectorRequestOptions) {
    return this.run(options, async signal => {
      const request = { ...input };
      checkProvision(request, this.capabilities);
      const project = this.config.projects.find(p => p.name === request.project);
      if (!project) fail('denied');
      const { titles, epoch } = await this.snapshot(signal);
      if (titles.has(request.name)) fail('conflict');
      if (await fs.realpath(project.path) !== project.path || !(await fs.lstat(project.path)).isDirectory()) fail('denied');
      const requestId = await this.reserve(request.idempotencyKey);
      const created = await aoeRequest(this.config.socketPath, signal, {
        profile: this.config.profile, title: request.name, path: project.path, tool: project.tool, idempotency_key: requestId,
      });
      const row = created.data as Row;
      if (epoch !== created.epoch || !safeId(row?.id) || this.match(row) !== project || row.title !== request.name ||
          row.idempotency_key !== requestId || row.initial_prompt_error != null || row.status === 'Error') fail('invalid-response');
      return { sessionId: row.id, requestId, idempotencyKey: request.idempotencyKey };
    });
  }
}
