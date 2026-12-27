import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { AoeSessionConnector } from '@fleet/core/dist/aoe-connector';
import { AoeEnvironment } from '@fleet/core/dist/aoe-environment';
import {
  HttpSessionConnector, SessionConnectorError, type ConnectorRequestOptions, type SessionConnector,
} from '@fleet/core/dist/session-connector';

const MAX_CONFIG_BYTES = 64 * 1024;
const SLUG = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const INVALID_ID = /[\u0000-\u001f\u007f\uD800-\uDFFF]/u;

interface SessionScope {
  expectedGeneration?: string;
  alias: string;
  allowFollowUp: boolean;
}

function invalidConfig(): never {
  throw new SessionConnectorError('invalid-config');
}

function settings(value: unknown, allowed: string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value) ||
      Object.keys(value).some(key => !allowed.includes(key))) invalidConfig();
  return value as Record<string, unknown>;
}

function slug(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 32 && value.trim() === value && SLUG.test(value);
}

export function readPrivateConfig(file: string): unknown {
  if (!isAbsolute(file)) invalidConfig();
  const before = lstatSync(file);
  if (!before.isFile() || (before.mode & 0o077) !== 0) invalidConfig();
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > MAX_CONFIG_BYTES ||
        stat.dev !== before.dev || stat.ino !== before.ino) invalidConfig();
    const buffer = Buffer.alloc(MAX_CONFIG_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const bytes = readSync(fd, buffer, length, buffer.length - length, null);
      if (bytes === 0) break;
      length += bytes;
    }
    if (length > MAX_CONFIG_BYTES) invalidConfig();
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)));
  } finally {
    closeSync(fd);
  }
}

function scopes(entries: unknown, followUps: boolean): ReadonlyMap<string, SessionScope> {
  if (!Array.isArray(entries) || !entries.length) invalidConfig();
  const byId = new Map<string, SessionScope>();
  const aliases = new Set<string>();
  for (const entry of entries) {
    const { id, alias, allowFollowUp = false, expectedGeneration } = settings(entry,
      followUps ? ['id', 'alias', 'allowFollowUp', 'expectedGeneration'] : ['id', 'alias']);
    if (expectedGeneration !== undefined && (typeof expectedGeneration !== 'string' ||
        !expectedGeneration.trim() || expectedGeneration.length > 256 || INVALID_ID.test(expectedGeneration))) invalidConfig();
    if (typeof id !== 'string' || !id.trim() || id.length > 256 || INVALID_ID.test(id) ||
        !slug(alias) || typeof allowFollowUp !== 'boolean' || byId.has(id) || aliases.has(alias)) invalidConfig();
    byId.set(id, { alias, allowFollowUp, expectedGeneration });
    aliases.add(alias);
  }
  return byId;
}

// This is an intent safeguard. The adapter remains responsible for run state,
// authorization and approvals at the point where it accepts an instruction.
function approvalSensitive(message: string): boolean {
  return /\b(?:approv(?:e|es|ed|ing|al|als)|authori[sz](?:e|es|ed|ing|ation)|force[\s-]*push)\b|(?:^|\s)--force(?:-with-lease)?\b/i.test(message) ||
    /\bpush\b[^\n]{0,80}\s-f\b/i.test(message) ||
    /\b(?:delete|remove|destroy|erase|drop)\b[\s\S]{0,80}\b(?:repository|repositories|repo|database|db)\b/i.test(message);
}

function scoped(connector: SessionConnector, byId: ReadonlyMap<string, SessionScope>): SessionConnector {
  const scopeFor = (id: string) => {
    const scope = byId.get(id);
    if (!scope) throw new SessionConnectorError('denied');
    return scope;
  };
  const matchesGeneration = (scope: SessionScope, generation: string | undefined) =>
    scope.expectedGeneration === undefined || scope.expectedGeneration === generation;
  const inspect = async (sessionId: string, options?: ConnectorRequestOptions) => {
    const scope = scopeFor(sessionId);
    const { generation, ...progress } = await connector.inspectProgress(sessionId, options);
    if (!matchesGeneration(scope, generation)) throw new SessionConnectorError('denied');
    return { ...progress, canFollowUp: scope.allowFollowUp && progress.state === 'running' && progress.canFollowUp };
  };
  return {
    async listSessions(options) {
      return (await connector.listSessions(options)).flatMap(({ generation, ...session }) => {
        const scope = byId.get(session.id);
        return scope && matchesGeneration(scope, generation) ? [{
          ...session, name: scope.alias,
          canFollowUp: scope.allowFollowUp && session.state === 'running' && session.canFollowUp,
        }] : [];
      });
    },
    inspectProgress: inspect,
    async sendFollowUp(sessionId, followUp, options) {
      const scope = scopeFor(sessionId);
      const message = followUp?.message;
      const idempotencyKey = followUp?.idempotencyKey;
      if ((followUp?.expectedGeneration !== undefined && followUp.expectedGeneration !== scope.expectedGeneration) ||
          !scope.allowFollowUp || typeof message !== 'string' || approvalSensitive(message)) {
        throw new SessionConnectorError('denied');
      }
      if (!(await inspect(sessionId, options)).canFollowUp) throw new SessionConnectorError('denied');
      return connector.sendFollowUp(sessionId, { message, idempotencyKey, expectedGeneration: scope.expectedGeneration }, options);
    },
  };
}

/** Both environment providers pass the same control-side intent safeguards. */
function managed(connector: SessionConnector): SessionConnector {
  const capabilities = connector.capabilities;
  if (!capabilities || !connector.startSession) invalidConfig();
  return {
    capabilities,
    listSessions: options => connector.listSessions(options),
    inspectProgress: (id, options) => connector.inspectProgress(id, options),
    async startSession(request, options) {
      const { project, name, message, idempotencyKey } = request;
      if (!capabilities.canStart || !capabilities.projects.includes(project) || !slug(name) ||
          typeof message !== 'string' || approvalSensitive(message)) throw new SessionConnectorError('denied');
      return connector.startSession!({ project, name, message, idempotencyKey }, options);
    },
    async sendFollowUp(id, request, options) {
      const { expectedGeneration, message, idempotencyKey } = request;
      if (!capabilities.canFollowUp || !expectedGeneration ||
          typeof message !== 'string' || approvalSensitive(message)) throw new SessionConnectorError('denied');
      return connector.sendFollowUp(id, { expectedGeneration, message, idempotencyKey }, options);
    },
  };
}

function environment(entry: Record<string, unknown>): SessionConnector {
  const fields = ['name', 'driver', 'timeoutMs', 'allowStart', 'allowFollowUp', 'projects'];
  const { allowStart = false, allowFollowUp = false, projects, timeoutMs } = entry;
  if (typeof allowStart !== 'boolean' || typeof allowFollowUp !== 'boolean' ||
      !Array.isArray(projects) || !projects.length || projects.length > 1000 ||
      (timeoutMs !== undefined && typeof timeoutMs !== 'number')) invalidConfig();
  if (entry.driver === 'http-environment') {
    const { baseUrl, token } = settings(entry, [...fields, 'baseUrl', 'token']);
    if (typeof baseUrl !== 'string' || typeof token !== 'string' || !projects.every(slug)) invalidConfig();
    return managed(new HttpSessionConnector({ baseUrl, token, timeoutMs,
      environment: { projects, canStart: allowStart, canFollowUp: allowFollowUp } }));
  }
  const { socketPath, profile, stateDirectory } = settings(entry, [...fields, 'socketPath', 'profile', 'stateDirectory']);
  if (typeof socketPath !== 'string' || typeof profile !== 'string' || typeof stateDirectory !== 'string') invalidConfig();
  const targets = projects.map(project => {
    const { name, path, tool } = settings(project, ['name', 'path', 'tool']);
    if (!slug(name) || typeof path !== 'string' || typeof tool !== 'string') invalidConfig();
    return { name, path, tool };
  });
  return managed(new AoeEnvironment({
    socketPath, profile, stateDirectory, projects: targets, timeoutMs, allowStart, allowFollowUp,
  }));
}

/** Read only operator-controlled settings. An unset path leaves connectors disabled. */
export function loadConnectors(): ReadonlyMap<string, SessionConnector> {
  const file = process.env.FLEET_CONNECTORS_FILE;
  if (file === undefined) return new Map();
  try {
    return connectorsFromSettings(readPrivateConfig(file));
  } catch {
    invalidConfig();
  }
}

/** Trusted server input only. The CLI simulation supplies ephemeral loopback fixtures here. */
export function connectorsFromSettings(input: unknown): ReadonlyMap<string, SessionConnector> {
  const result = new Map<string, SessionConnector>();
  try {
    const { connectors } = settings(input, ['connectors']);
    if (!Array.isArray(connectors)) invalidConfig();
    for (const entry of connectors) {
      if (entry?.driver === 'http-environment' || entry?.driver === 'aoe-environment') {
        if (!slug(entry.name) || result.has(entry.name) || entry.name === 'paired') invalidConfig();
        result.set(entry.name, environment(entry));
        continue;
      }
      const config = settings(entry, [
        'name', 'driver', 'baseUrl', 'token', 'socketPath', 'timeoutMs', 'sessions',
      ]);
      const { name, driver, baseUrl, token, socketPath, timeoutMs, sessions } = config;
      if (!slug(name) || result.has(name) || (timeoutMs !== undefined && typeof timeoutMs !== 'number')) invalidConfig();
      if (driver === 'http') {
        if ('socketPath' in config || typeof baseUrl !== 'string' || typeof token !== 'string') invalidConfig();
        result.set(name, scoped(new HttpSessionConnector({ baseUrl, token, timeoutMs }), scopes(sessions, true)));
      } else if (driver === 'aoe') {
        if ('baseUrl' in config || 'token' in config || typeof socketPath !== 'string') invalidConfig();
        const aliases = Array.from(scopes(sessions, false), ([id, { alias }]) => ({ id, alias }));
        result.set(name, new AoeSessionConnector({ socketPath, sessions: aliases, timeoutMs }));
      } else {
        invalidConfig();
      }
    }
    return result;
  } catch {
    // File, parser and constructor failures may contain paths or credentials.
    invalidConfig();
  }
}
