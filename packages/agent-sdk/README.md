# Fleet paired-agent SDK

This private, dependency-free package provides an outbound pairing client. Download the `fleet-agent-sdk` artifact and `SHA256SUMS` from a successful main-branch [Test and publish run](https://github.com/CPayne6/voice-fleet/actions/workflows/deploy.yml), verify the archive checksum through a trusted channel, and install the verified tarball on the agent host with `npm install /absolute/path/fleet-agent-sdk-0.1.0.tgz`. Artifacts have limited retention and may require GitHub access; the SDK is not published to npm. You can also build a local tarball with `pnpm --filter @fleet/agent-sdk pack`. Node 22 or newer is required.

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

During a running agent process, transient transport failures, timeouts, 408, 429 and server errors receive bounded, abortable retries. A result retry sends the identical previously computed result; the provider is not executed again. An updated self-hosted broker accepts an identical, currently authorized result acknowledgement for up to ten minutes, subject to a 10,000-receipt capacity; it retains a digest rather than result text. A changed result, stale binding, revoked grant, expired or evicted receipt fails closed. Older servers may return a denial after receiving a result whose acknowledgement was lost; the SDK reports that outcome as unknown. If retries are exhausted, the run exits and the caller must decide how to reconnect.

The broker marks a poll operation delivered before returning it. A lost poll response is not redelivered, and neither the in-memory result nor event cursor survives an SDK process restart. Check the agent's own durable state before retrying an uncertain instruction. Provider follow-ups must continue to enforce durable idempotency independently. Aborting the supplied signal interrupts SDK backoff and the built-in HTTP request; it cannot cancel a provider operation already accepted by the provider.
