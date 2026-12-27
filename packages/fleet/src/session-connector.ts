const STATES = ['idle', 'running', 'waiting', 'completed', 'failed', 'cancelled'] as const;
export type ExternalSessionState = typeof STATES[number];

export interface ExternalSession {
  id: string;
  project?: string;
  generation?: string;
  name: string;
  state: ExternalSessionState;
  canFollowUp: boolean;
}

export interface ExternalSessionProgress {
  sessionId: string;
  project?: string;
  generation?: string;
  state: ExternalSessionState;
  canFollowUp: boolean;
  summary?: string;
}

export interface FollowUp {
  expectedGeneration?: string;
  message: string;
  idempotencyKey: string;
}

export interface FollowUpReceipt {
  generation?: string;
  sessionId: string;
  idempotencyKey: string;
  requestId: string;
}

export interface ConnectorRequestOptions {
  signal?: AbortSignal;
}

/** Operator-granted ceiling. A session can narrow these permissions further. */
export interface EnvironmentCapabilities {
  readonly projects: readonly string[];
  readonly canStart: boolean;
  readonly canFollowUp: boolean;
}

export interface StartSession {
  project: string;
  name: string;
  message: string;
  idempotencyKey: string;
}

export interface StartSessionReceipt {
  sessionId: string;
  idempotencyKey: string;
  requestId: string;
}

export interface SessionConnector {
  readonly capabilities?: EnvironmentCapabilities;
  startSession?(request: StartSession, options?: ConnectorRequestOptions): Promise<StartSessionReceipt>;
  listSessions(options?: ConnectorRequestOptions): Promise<ExternalSession[]>;
  inspectProgress(sessionId: string, options?: ConnectorRequestOptions): Promise<ExternalSessionProgress>;
  sendFollowUp(sessionId: string, followUp: FollowUp, options?: ConnectorRequestOptions): Promise<FollowUpReceipt>;
}

const MESSAGES = {
  'invalid-config': 'Invalid session connector configuration',
  'invalid-request': 'Invalid session connector request',
  'invalid-response': 'Invalid session connector response',
  denied: 'Session connector denied the request',
  'not-found': 'External session was not found',
  conflict: 'Session connector reported a conflict',
  unavailable: 'Session connector unavailable',
  aborted: 'Session connector request was cancelled',
  timeout: 'Session connector request timed out',
} as const;

export class SessionConnectorError extends Error {
  constructor(readonly code: keyof typeof MESSAGES, readonly status?: number) {
    super(MESSAGES[code]);
    this.name = 'SessionConnectorError';
  }
}

export interface HttpSessionConnectorOptions {
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  environment?: EnvironmentCapabilities;
}

const MAX_BODY_BYTES = 256 * 1024;
const MAX_SESSIONS = 1000;
const MAX_MESSAGE_LENGTH = 8192;
const MAX_SUMMARY_LENGTH = 4096;
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const INVALID_TEXT = /[\u0000\uD800-\uDFFF]/u;

function invalidResponse(): never {
  throw new SessionConnectorError('invalid-response');
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalidResponse();
  return value as Record<string, unknown>;
}

function text(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && !!value.trim() && !INVALID_TEXT.test(value);
}

function id(value: unknown): value is string {
  return text(value, 256) && !/[\u0001-\u001f\u007f]/.test(value);
}

function alias(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 32 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value);
}

function state(value: unknown): value is ExternalSessionState {
  return typeof value === 'string' && STATES.some(item => item === value);
}

function readSession(value: unknown): ExternalSession {
  const { id: sessionId, generation, name, state: sessionState, canFollowUp } = object(value);
  if (!id(sessionId) || !text(name, 256) || !state(sessionState) || typeof canFollowUp !== 'boolean') {
    invalidResponse();
  }
  return { id: sessionId, name, state: sessionState, canFollowUp, ...(id(generation) ? { generation } : {}) };
}

function endpoint(baseUrl: string): URL {
  if (typeof baseUrl !== 'string' || baseUrl.trim() !== baseUrl || /[\r\n\t]/.test(baseUrl)) {
    throw new SessionConnectorError('invalid-config');
  }
  let url: URL;
  try { url = new URL(baseUrl); } catch { throw new SessionConnectorError('invalid-config'); }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash) {
    throw new SessionConnectorError('invalid-config');
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/';
  return url;
}

function responseError(status: number): SessionConnectorError {
  if (status === 401 || status === 403) return new SessionConnectorError('denied', status);
  if (status === 404) return new SessionConnectorError('not-found', status);
  if (status === 409) return new SessionConnectorError('conflict', status);
  return new SessionConnectorError(status >= 400 ? 'unavailable' : 'invalid-response', status);
}

async function jsonResponse(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json' || !response.body ||
      Number(response.headers.get('content-length')) > MAX_BODY_BYTES) {
    void response.body?.cancel().catch(() => {});
    invalidResponse();
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let length = 0;
  let decoded = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) invalidResponse();
      try { decoded += decoder.decode(value, { stream: true }); } catch { invalidResponse(); }
    }
    try { return JSON.parse(decoded + decoder.decode()); } catch { invalidResponse(); }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Use only in the trusted application process with operator-configured settings. */
export class HttpSessionConnector implements SessionConnector {
  readonly #base: URL;
  readonly #token: string;
  readonly #timeoutMs: number;

  readonly #environment?: EnvironmentCapabilities;
  get capabilities(): EnvironmentCapabilities | undefined { return this.#environment; }

  constructor({ baseUrl, token, timeoutMs = 5000, environment }: HttpSessionConnectorOptions) {
    this.#base = endpoint(baseUrl);
    if (typeof token !== 'string' || token.trim() !== token || !/^[A-Za-z0-9._~+/-]+=*$/.test(token) || token.length > 4096 ||
        !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) {
      throw new SessionConnectorError('invalid-config');
    }
    this.#token = token;
    this.#timeoutMs = timeoutMs;
    if (environment !== undefined) {
      const { projects, canStart, canFollowUp } = environment ?? {};
      if (!Array.isArray(projects) || !projects.length || projects.length > MAX_SESSIONS ||
          !Array.from(projects).every(alias) || new Set(projects).size !== projects.length ||
          typeof canStart !== 'boolean' || typeof canFollowUp !== 'boolean') {
        throw new SessionConnectorError('invalid-config');
      }
      this.#environment = Object.freeze({ projects: Object.freeze([...projects]), canStart, canFollowUp });
    }
  }

  async startSession(request: StartSession, options?: ConnectorRequestOptions): Promise<StartSessionReceipt> {
    const { project, name, message, idempotencyKey } = request;
    if (!this.#environment?.canStart || !this.#environment.projects.includes(project)) {
      throw new SessionConnectorError('denied');
    }
    if (!alias(name) || !text(message, MAX_MESSAGE_LENGTH) || typeof idempotencyKey !== 'string' ||
        !KEY_PATTERN.test(idempotencyKey)) throw new SessionConnectorError('invalid-request');
    const url = new URL('v1/sessions', this.#base);
    const receipt = object(await this.#request(url, 202, options, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({ project, name, message }),
    }));
    if (receipt.project !== project || receipt.name !== name || receipt.idempotencyKey !== idempotencyKey ||
        !id(receipt.requestId) || !id(receipt.sessionId)) invalidResponse();
    return { sessionId: receipt.sessionId, requestId: receipt.requestId, idempotencyKey };
  }

  async listSessions(options?: ConnectorRequestOptions): Promise<ExternalSession[]> {
    const url = new URL('v1/sessions', this.#base);
    const { sessions } = object(await this.#request(url, 200, options));
    if (!Array.isArray(sessions) || sessions.length > MAX_SESSIONS) invalidResponse();
    const rows = sessions.map(readSession);
    if (new Set(rows.map(row => row.id)).size !== rows.length) invalidResponse();
    const environment = this.#environment;
    if (!environment) return rows;
    return rows.flatMap((row, index) => {
      const { project } = object(sessions[index]);
      if (!alias(project) || !environment.projects.includes(project)) return [];
      if (!alias(row.name) || !row.generation) invalidResponse();
      return [{ ...row, project, canFollowUp: environment.canFollowUp && row.state === 'running' && row.canFollowUp }];
    });
  }

  async inspectProgress(sessionId: string, options?: ConnectorRequestOptions): Promise<ExternalSessionProgress> {
    if (!id(sessionId)) throw new SessionConnectorError('invalid-request');
    const url = new URL('v1/sessions/progress', this.#base);
    url.searchParams.set('sessionId', sessionId);
    const response = object(await this.#request(url, 200, options));
    const { state: sessionState, summary, canFollowUp, generation } = response;
    if (response.sessionId !== sessionId || !state(sessionState) || typeof canFollowUp !== 'boolean' ||
        (summary !== undefined && !text(summary, MAX_SUMMARY_LENGTH))) invalidResponse();
    const environment = this.#environment;
    const { project } = response;
    if (environment) {
      if (!alias(project) || !environment.projects.includes(project)) throw new SessionConnectorError('denied');
      if (!id(generation)) invalidResponse();
    }
    return {
      sessionId, state: sessionState,
      canFollowUp: environment ? environment.canFollowUp && sessionState === 'running' && canFollowUp : canFollowUp,
      ...(environment && alias(project) ? { project } : {}),
      ...(summary === undefined ? {} : { summary }),
      ...(id(generation) ? { generation } : {}),
    };
  }

  async sendFollowUp(sessionId: string, followUp: FollowUp, options?: ConnectorRequestOptions): Promise<FollowUpReceipt> {
    const { message, idempotencyKey, expectedGeneration } = followUp;
    const guarded = expectedGeneration !== undefined;
    if ((guarded && !id(expectedGeneration)) || !id(sessionId) || !text(message, MAX_MESSAGE_LENGTH) || typeof idempotencyKey !== 'string' ||
        idempotencyKey.trim() !== idempotencyKey || !KEY_PATTERN.test(idempotencyKey)) {
      throw new SessionConnectorError('invalid-request');
    }
    if (this.#environment) {
      if (!this.#environment.canFollowUp || !guarded) throw new SessionConnectorError('denied');
      const progress = await this.inspectProgress(sessionId, options);
      if (!progress.canFollowUp || progress.generation !== expectedGeneration) throw new SessionConnectorError('denied');
    }
    const url = new URL(guarded ? 'v1/sessions/guarded-follow-ups' : 'v1/sessions/follow-ups', this.#base);
    const response = object(await this.#request(url, 202, options, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({ sessionId, message, expectedGeneration }),
    }));
    if ((guarded && response.generation !== expectedGeneration) ||
        response.sessionId !== sessionId || response.idempotencyKey !== idempotencyKey || !id(response.requestId)) {
      invalidResponse();
    }
    return { sessionId, idempotencyKey, requestId: response.requestId, ...(guarded ? { generation: expectedGeneration } : {}) };
  }

  async #request(url: URL, status: number, options?: ConnectorRequestOptions, init?: RequestInit): Promise<unknown> {
    const deadline = AbortSignal.timeout(this.#timeoutMs);
    const caller = options?.signal;
    const signal = caller ? AbortSignal.any([caller, deadline]) : deadline;
    try {
      signal.throwIfAborted();
      const headers = new Headers(init?.headers);
      headers.set('Accept', 'application/json');
      headers.set('Authorization', 'Bearer ' + this.#token);
      const response = await fetch(url, {
        ...init, headers, signal, redirect: 'error', credentials: 'omit', cache: 'no-store',
      });
      if (response.status !== status) {
        void response.body?.cancel().catch(() => {});
        throw responseError(response.status);
      }
      return await jsonResponse(response);
    } catch (error) {
      // Fetch and JSON errors may contain backend data, credentials or URLs.
      if (error instanceof SessionConnectorError && !signal.aborted) throw error;
      if (caller?.aborted) throw new SessionConnectorError('aborted');
      if (deadline.aborted) throw new SessionConnectorError('timeout');
      throw new SessionConnectorError('unavailable');
    }
  }
}
