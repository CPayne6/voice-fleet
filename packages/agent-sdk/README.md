# Fleet paired-agent SDK

This private, dependency-free package provides an outbound pairing client. Build a local tarball with `pnpm --filter @fleet/agent-sdk pack` and install that tarball on the agent host; it is not published to npm. Node 22 or newer is required.

The `fleet-agent enroll|claim|run /absolute/private-config.json` command uses a mode-0600 configuration and state file. The configuration contains the trusted Fleet HTTPS origin, Access service-token credentials, a lowercase agent alias, immutable session ID and generation, a new absolute state-file path, and an absolute path to a trusted provider module. See [the repository pairing guide](../../docs/PLUGIN-PAIRING.md) for the full setup and limitations. Never put credentials, proofs, or one-time codes in source control or logs.

For embedded use, `createClient(config)` provides `enroll`, `claim`, `request`, and `run`; `execute` applies a progress or follow-up request to a provider. Providers implement `snapshot(sessionId, generation)` and may implement `acceptIfGeneration` only if they atomically enforce their own authorization, active state, pinned generation, and durable idempotency. Optional `events(sessionId, generation, cursor)` returns bounded fixed lifecycle events with stable IDs and timestamps. See the exported TypeScript declarations for the exact interface.

`projectProviderEvents('claude' | 'codex', stdout)` projects structured CLI output into fixed labels only. It intentionally omits raw text and does not create durable IDs; a trusted backend must supply stable IDs and session binding before emitting events. The SDK does not discover or attach to existing CLI sessions automatically. Server revocation stops later polls and results but cannot recall an already delivered action. A provider must enforce authorization at acceptance.

Local checks use synthetic credentials and loopback fixtures. Before use with a real agent, verify the provider adapter, ingress, permissions, revocation behavior and device path independently.

A minimal embedded integration can keep the returned proof in private state and run only after the owner approves the displayed code:

```js
const { createClient } = require('@fleet/agent-sdk');
// Load config from an operator-protected file; never embed credentials in code.
const client = createClient(config);
const pending = await client.enroll({displayName, sessionId, generation});
// Display pending.code, then retain pending.proof privately. After owner approval:
const binding = await client.claim(pending);
await client.run(binding, provider, abortController.signal);
```

The provider's `snapshot` is the status interface. Add `acceptIfGeneration` only for an authorized follow-up implementation, and `events` only for stable, bounded lifecycle events. Persist the proof separately from logs and user-visible code. A restart may replay events; stable IDs allow the server to deduplicate them.
