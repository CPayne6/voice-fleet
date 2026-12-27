import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import { posix } from 'node:path';
import { normalizeSessionName } from './commands';
import {
  SessionConnectorError, type ConnectorRequestOptions, type ExternalSession,
  type ExternalSessionProgress, type ExternalSessionState, type FollowUp,
  type FollowUpReceipt, type SessionConnector,
} from './session-connector';

export interface AoeSessionConnectorOptions {
  socketPath: string;
  sessions: readonly { id: string; alias: string }[];
  timeoutMs?: number;
}

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_SESSIONS = 1000;

function invalid(): never {
  throw new SessionConnectorError('invalid-response');
}

function validId(id: unknown): id is string {
  return typeof id === 'string' && id.length <= 256 && !!id.trim() && !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(id);
}

// AoE reports process state. An idle agent has not necessarily completed a task.
export function state(status: unknown): ExternalSessionState | undefined {
  switch (status) {
    case 'Idle': return 'idle';
    case 'Running': return 'running';
    case 'Waiting': return 'waiting';
    case 'Error': return 'failed';
    case 'Unknown': case 'Creating': case 'Starting': case 'Deleting': case 'Stopped': return undefined;
    default: invalid();
  }
}

export function planSummary(plan: unknown): string | undefined {
  if (plan == null) return;
  if (typeof plan !== 'object' || !('completed' in plan) || !('total' in plan)) invalid();
  const { completed, total } = plan;
  if (typeof completed !== 'number' || typeof total !== 'number' || !Number.isSafeInteger(completed) ||
      !Number.isSafeInteger(total) || completed < 0 || completed > total) invalid();
  return total ? `${completed} of ${total} plan steps complete.` : undefined;
}

type Mutation = { kind: 'start'; body: { profile: string; path: string; tool: string; title: string; title_typed: true; view: 'structured'; initial_prompt: string; idempotency_key: string } }
  | { kind: 'send'; id: string; body: { text: string; prompt_id: string; no_revive: true } };

export async function aoeRequest(socketPath: string, signal: AbortSignal, mutation?: Mutation) {
  const uid = os.userInfo().uid;
  const directory = posix.dirname(socketPath);
  const [parent, socket, resolved] = await Promise.all([fs.lstat(directory), fs.lstat(socketPath), fs.realpath(directory)]);
  if (uid < 0 || resolved !== directory || !parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o777) !== 0o700 ||
      !socket.isSocket() || socket.uid !== uid || (socket.mode & 0o777) !== 0o600) {
    throw new SessionConnectorError('denied');
  }
  signal.throwIfAborted();
  const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const headers = { Host: 'localhost', Accept: 'application/json' };
    if (!mutation) {
      http.get({ socketPath, path: '/api/sessions?state=live', agent: false, signal, headers }, resolve).on('error', reject);
      return;
    }
    if (mutation.kind === 'send' && !/^[a-zA-Z0-9_-]+$/.test(mutation.id)) invalid();
    const path = mutation.kind === 'start' ? '/api/sessions' : '/api/sessions/' + mutation.id + '/acp/prompt';
    const body = JSON.stringify(mutation.body);
    http.request({ socketPath, path, agent: false, signal, method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } },
    resolve).on('error', reject).end(body);
  });
  try {
    const status = response.statusCode;
    if (status === 401 || status === 403) throw new SessionConnectorError('denied', status);
    if (mutation && status === 409) throw new SessionConnectorError('conflict', status);
    if (mutation && status === 404) throw new SessionConnectorError('not-found', status);
    if (mutation?.kind === 'send' ? status !== 202 : status !== 200 && !(mutation && status === 201)) throw new SessionConnectorError('unavailable', status);
    const headers = response.headers;
    const epoch = headers['aoe-runtime-epoch'];
    if ((mutation?.kind !== 'send' && (typeof epoch !== 'string' || !epoch || !/^\d+$/.test(String(headers['aoe-runtime-revision'])))) ||
        headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') invalid();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > MAX_BYTES) invalid();
      chunks.push(chunk);
    }
    try { return { epoch, data: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) as unknown }; }
    catch { invalid(); }
  } finally { response.destroy(); }
}

/** Read-only Agent of Empires v1.30.0 snapshot. Never opens a transcript or a pane. */
export class AoeSessionConnector implements SessionConnector {
  private readonly aliases = new Map<string, string>();
  private readonly socketPath: string;
  private readonly timeoutMs: number;

  constructor({ socketPath, sessions, timeoutMs = 5000 }: AoeSessionConnectorOptions) {
    if (typeof socketPath !== 'string' || !posix.isAbsolute(socketPath) || posix.normalize(socketPath) !== socketPath ||
        /[\u0000-\u001f\\]/.test(socketPath) || Buffer.byteLength(socketPath) > 103 || socketPath.endsWith('/') ||
        !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000 ||
        !Array.isArray(sessions) || !sessions.length || sessions.length > MAX_SESSIONS) {
      throw new SessionConnectorError('invalid-config');
    }
    this.socketPath = socketPath;
    this.timeoutMs = timeoutMs;
    const names = new Set<string>();
    for (const entry of sessions) {
      const name = typeof entry?.alias === 'string' && normalizeSessionName(entry.alias);
      if (!name || !validId(entry.id) || this.aliases.has(entry.id) || names.has(name)) {
        throw new SessionConnectorError('invalid-config');
      }
      names.add(name);
      this.aliases.set(entry.id, name);
    }
  }

  private async snapshot({ signal: caller }: ConnectorRequestOptions = {}) {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
    try {
      signal.throwIfAborted();
      const { data } = await aoeRequest(this.socketPath, signal);
      signal.throwIfAborted();
      if (!data || typeof data !== 'object' || !('sessions' in data) || !Array.isArray(data.sessions)) invalid();
      const seen = new Set<string>();
      const rows = new Map<string, ExternalSessionProgress>();
      for (const row of data.sessions) {
        if (!validId(row?.id) || seen.has(row.id)) invalid();
        seen.add(row.id);
        if (!this.aliases.has(row.id) || row.archived_at != null || row.trashed_at != null || row.ignored_at != null) continue;
        const current = state(row.status);
        if (!current) continue;
        const summary = planSummary(row.plan_summary);
        rows.set(row.id, { sessionId: row.id, state: current, canFollowUp: false, ...(summary && { summary }) });
      }
      return rows;
    } catch (error) {
      if (caller?.aborted) throw new SessionConnectorError('aborted');
      if (timeout.aborted) throw new SessionConnectorError('timeout');
      if (error instanceof SessionConnectorError) throw error;
      throw new SessionConnectorError('unavailable');
    }
  }

  async listSessions(options?: ConnectorRequestOptions): Promise<ExternalSession[]> {
    const rows = await this.snapshot(options);
    const result: ExternalSession[] = [];
    for (const [id, name] of this.aliases) {
      const row = rows.get(id);
      if (row) result.push({ id, name, state: row.state, canFollowUp: false });
    }
    return result;
  }

  async inspectProgress(sessionId: string, options?: ConnectorRequestOptions): Promise<ExternalSessionProgress> {
    if (!this.aliases.has(sessionId)) throw new SessionConnectorError('not-found');
    const row = (await this.snapshot(options)).get(sessionId);
    if (!row) throw new SessionConnectorError('not-found');
    return row;
  }

  async sendFollowUp(_sessionId: string, _followUp: FollowUp, _options?: ConnectorRequestOptions): Promise<FollowUpReceipt> {
    throw new SessionConnectorError('denied');
  }
}
