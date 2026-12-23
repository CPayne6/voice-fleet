import { readPrivateConfig } from './connectors';
import { createHmac } from 'node:crypto';
import type { PluginLinks } from './plugin-links';

const STATES = new Set(['idle', 'running', 'waiting', 'completed', 'failed', 'cancelled', 'healthy', 'degraded', 'offline']);
const MAX_RESPONSE = 8192;
type Binding = { id: string; generation: string };
type Plugin = { base: URL; token: string; actions: Map<string, Map<string, Binding>> };

function invalid(): never { throw new Error('Invalid plugin configuration'); }
function unavailable(): never { throw new Error('Plugin query unavailable'); }

function fields(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) invalid();
  return value as Record<string, unknown>;
}

function list(value: unknown, max: number, allowEmpty = false): unknown[] {
  if (!Array.isArray(value) || value.length > max || (!allowEmpty && !value.length)) invalid();
  return value;
}

function slug(value: unknown): string {
  if (typeof value !== 'string' || value.length > 32 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value)) invalid();
  return value;
}

function opaque(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(value)) invalid();
  return value;
}

function endpoint(value: unknown): URL {
  // Check the literal HTTP authority before URL normalizes shortened/numeric IPv4.
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\?#\u0000-\u001f\u007f]/.test(value) ||
      !/^(?:https:\/\/[^/@]+|http:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d+)?)(?:\/|$)/.test(value)) invalid();
  const base = new URL(value);
  if (base.username || base.password) invalid();
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  return base;
}

function parse(input: unknown): Map<string, Plugin> {
  const registry = new Map<string, Plugin>();
  for (const item of list(fields(input, ['plugins']).plugins, 16, true)) {
    const config = fields(item, ['name', 'baseUrl', 'token', 'actions']);
    const name = slug(config.name);
    const token = config.token;
    if (registry.has(name) || typeof token !== 'string' || token.length > 4096 || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) invalid();
    const actions: Plugin['actions'] = new Map();
    for (const entry of list(config.actions, 16)) {
      const action = fields(entry, ['name', 'targets']);
      const key = slug(action.name);
      if (actions.has(key)) invalid();
      const targets = new Map<string, Binding>();
      const ids = new Set<string>();
      for (const row of list(action.targets, 32)) {
        const target = fields(row, ['alias', 'id', 'generation']);
        const alias = slug(target.alias);
        const id = opaque(target.id);
        if (targets.has(alias) || ids.has(id)) invalid();
        ids.add(id);
        targets.set(alias, { id, generation: opaque(target.generation) });
      }
      actions.set(key, targets);
    }
    registry.set(name, { base: endpoint(config.baseUrl), token, actions });
  }
  return registry;
}

async function payload(response: Response) {
  if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > MAX_RESPONSE ||
      response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    void response.body?.cancel().catch(() => {});
    unavailable();
  }
  const reader = response.body.getReader();
  const bytes = Buffer.alloc(MAX_RESPONSE);
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.length > MAX_RESPONSE) unavailable();
      bytes.set(value, size);
      size += value.length;
    }
    const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size));
    return fields(JSON.parse(json), ['action', 'target', 'generation', 'state']);
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Only configured aliases cross the speech boundary. No request accepts arbitrary transcript text. */
export class PluginRegistry {
  readonly #plugins: Map<string, Plugin>;

  constructor(input: unknown = { plugins: [] }) {
    try { this.#plugins = parse(input); } catch { invalid(); }
  }

  names(): string[] { return [...this.#plugins.keys()]; }

  catalog() {
    return Array.from(this.#plugins, ([name, plugin]) => {
      const scope = Array.from(plugin.actions, ([action, targets]) => [action, [...targets]]);
      // A credential rotation can switch accounts even when the endpoint and aliases stay the same.
      const binding = createHmac('sha256', plugin.token).update(JSON.stringify([name, plugin.base.href, scope])).digest('hex');
      const actions = Array.from(plugin.actions, ([name, targets]) => ({ name, targets: [...targets.keys()] }));
      return { name, actions, binding };
    });
  }

  describe(name: string): string {
    const plugin = this.#plugins.get(name);
    if (!plugin) unavailable();
    const options = [...plugin.actions].slice(0, 3).map(([action, targets]) =>
      action + ' for ' + [...targets.keys()].slice(0, 3).join(', ') + (targets.size > 3 ? ' and more' : ''));
    return name + ' supports ' + options.join('. ') + '.' + (plugin.actions.size > 3 ? ' More actions are available.' : '');
  }

  async query(name: string, action: string, target: string): Promise<string> {
    const plugin = this.#plugins.get(name);
    const binding = plugin?.actions.get(action)?.get(target);
    if (!plugin || !binding) unavailable();
    const url = new URL('v1/queries/' + action, plugin.base);
    url.searchParams.set('target', binding.id);
    try {
      const result = await payload(await fetch(url, {
        method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(3000),
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + plugin.token },
      }));
      if (result.action !== action || result.target !== binding.id || result.generation !== binding.generation ||
          typeof result.state !== 'string' || !STATES.has(result.state)) unavailable();
      return target + ' on ' + name + ' is ' + result.state + '.';
    } catch {
      // Never pass upstream text, parser details or URLs to speech or logs.
      unavailable();
    }
  }
}

/** A live room must consult the current owner grants on every turn. */
export class LinkedPlugins {
  private readonly entries;
  constructor(private readonly registry: PluginRegistry, private readonly links: PluginLinks) {
    this.entries = registry.catalog();
  }

  async catalog() {
    const active = await this.links.active();
    return this.entries.map(entry => ({ ...entry, linked: active.get(entry.name) === entry.binding }));
  }

  async setLinked(name: string, binding: unknown, linked: boolean) {
    const entry = this.entries.find(item => item.name === name);
    if (!entry || binding !== entry.binding) return false;
    if (linked) await this.links.link(name, entry.binding);
    else await this.links.unlink(name);
    return true;
  }

  async names() {
    return (await this.catalog()).filter(entry => entry.linked).map(entry => entry.name);
  }

  async describe(name: string) {
    if (!(await this.names()).includes(name)) unavailable();
    return this.registry.describe(name);
  }

  async query(name: string, action: string, target: string) {
    if (!(await this.names()).includes(name)) unavailable();
    const reply = await this.registry.query(name, action, target);
    if (!(await this.names()).includes(name)) unavailable();
    return reply;
  }
}

export function pluginsFromSettings(input: unknown): PluginRegistry {
  if (input === undefined) invalid();
  return new PluginRegistry(input);
}

export function loadPlugins(): PluginRegistry {
  const file = process.env.FLEET_PLUGINS_FILE;
  if (file === undefined) return new PluginRegistry();
  try { return pluginsFromSettings(readPrivateConfig(file)); } catch { invalid(); }
}
