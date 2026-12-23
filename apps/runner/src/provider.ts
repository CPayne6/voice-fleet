export type CodingProvider = 'claude' | 'codex';

export function invocation(provider: CodingProvider, resume: boolean, gateway = 'http://fleet-gateway:8080') {
  const args = provider === 'claude'
    ? ['claude', '-p', '--permission-mode', 'acceptEdits', ...(resume ? ['--continue'] : []), '--verbose', '--output-format', 'stream-json']
    : ['codex', 'exec', '--sandbox', 'workspace-write',
       '-c','model_provider="fleet"',
       '-c','model_providers.fleet.name="Fleet"',
       '-c','model_providers.fleet.wire_api="responses"',
       '-c','model_providers.fleet.env_key="CODEX_API_KEY"',
       '-c','model_providers.fleet.supports_websockets=false',
       '-c','model_providers.fleet.base_url='+JSON.stringify(gateway+'/v1'),
       ...(resume ? ['resume', '--last'] : []), '--json', '-'];
  const env: Record<string,string> = provider === 'claude'
    ? { ANTHROPIC_BASE_URL: gateway, ANTHROPIC_AUTH_TOKEN:'local-gateway', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1', DISABLE_AUTOUPDATER:'1' }
    : { OPENAI_BASE_URL: gateway+'/v1', CODEX_API_KEY:'local-gateway' };
  return { args, env };
}

// Pairing uses opaque provider UUIDs only; names, paths and implicit latest
// selection can resolve to a different session or workspace.
export function pairedInvocation(provider: CodingProvider, sessionId: string, gateway = 'http://fleet-gateway:8080') {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) throw Error('Invalid provider session ID');
  const result = invocation(provider, false, gateway);
  if (provider === 'claude') result.args.splice(4, 0, '--resume', sessionId);
  else result.args.splice(result.args.length - 2, 0, 'resume', sessionId);
  return result;
}

/** Extract only an explicitly emitted provider identity; never infer the latest. */
export function providerSessionId(provider: CodingProvider, stdout: string): string {
  let id: string | undefined;
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    const event: unknown = JSON.parse(line);
    if (!event || typeof event !== 'object') continue;
    const row = event as Record<string,unknown>;
    const candidate = provider === 'claude' && row.type === 'system' && row.subtype === 'init' ? row.session_id
      : provider === 'codex' && row.type === 'thread.started' ? row.thread_id : undefined;
    if (candidate === undefined) continue;
    if (typeof candidate !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidate) || (id && id !== candidate)) throw Error('Invalid provider session identity');
    id = candidate;
  }
  if (!id) throw Error('Provider session identity missing');
  return id;
}
