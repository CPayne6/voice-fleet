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
