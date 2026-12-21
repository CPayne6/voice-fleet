# Agent of Empires session status

Fleet can read selected existing sessions from [Agent of Empires v1.30.0](https://github.com/agent-of-empires/agent-of-empires/releases/tag/v1.30.0). AoE manages the sessions, working directories, worker limits and approvals. This adapter is a server-side library. It does not register a connector automatically or start a daemon.

## Trusted host integration

Use a trusted local process running as the AoE daemon owner. Supply the canonical absolute path of its private `daemon/api.sock`, and configure the exact AoE session IDs and spoken aliases in private operator settings. Never pass the daemon socket to an agent, browser, phone or public proxy. The [owner socket](https://github.com/agent-of-empires/agent-of-empires/blob/v1.30.0/src/server/peer.rs) grants broader access than this read-only adapter uses. A read-only filesystem mount does not restrict the HTTP methods a socket client can send. Protect the process, its account and the entire parent path.

Example host code, with placeholders for the socket path and opaque session IDs, uses the built module directly.

```ts
import { AoeSessionConnector } from '@fleet/core/dist/aoe-connector';

const connector = new AoeSessionConnector({
  socketPath: '/private/aoe/daemon/api.sock',
  sessions: [
    { id: 'exact-id-from-aoe', alias: 'atlas' },
    { id: 'another-id-from-aoe', alias: 'login' },
  ],
  timeoutMs: 5000,
});
```

The socket must be owned by the process user with mode 0600, inside a directory owned by that user with mode 0700. Supply a canonical path of at most 103 bytes. Symlinked paths fail the check. The checks cannot distinguish a malicious process running as the same user. There is no TCP fallback or token lookup.

Configure between 1 and 1,000 unique session IDs. Aliases must start with a letter and use up to 32 letters, digits and single internal hyphens. Fleet normalizes aliases to lowercase and rejects duplicate names. Session IDs remain case-sensitive. Use the returned ID for progress lookups. Titles, project paths and list positions never select a session.

## What Fleet can report

Each read requests the [live session list](https://github.com/agent-of-empires/agent-of-empires/blob/v1.30.0/docs/api.md#get-apisessions) once. The daemon returns all live rows to the trusted process. Only configured IDs are returned to the caller. Archived, trashed and ignored sessions are excluded. An absent session stays unavailable until it reappears with the same ID.

| AoE status | Fleet status |
| --- | --- |
| Running | running |
| Waiting | waiting |
| Idle | idle |
| Error | failed |
| Unknown, Creating, Starting, Deleting or Stopped | omitted because the connector has no matching state |

An idle agent may still have unfinished work. Progress includes numeric plan counts when available. Fleet does not read terminal output, transcripts or raw plan titles. Responses exceeding 4 MiB, duplicate IDs and missing runtime cursor headers fail the read. Timeout defaults to five seconds and is configurable from 1 to 30,000 milliseconds.

All rows have `canFollowUp: false`. Follow-ups fail locally without contacting AoE. Before enabling any writes, resolve ownership and authorization at submission time and verify conversation continuity. The [HTTP prompt handler](https://github.com/agent-of-empires/agent-of-empires/blob/v1.30.0/src/server/api/acp/prompt.rs) can clear an ignored marker and the [ACP connection logic](https://github.com/agent-of-empires/agent-of-empires/blob/v1.30.0/src/acp/acp_client/connection/establish.rs) can fall back to a fresh conversation if loading fails.

## Verification

Run `pnpm exec tsc -b packages/fleet` and `node packages/fleet/dist/aoe-connector.test.js`. The tests use synthetic responses and, on Unix, a temporary socket with a mock HTTP server. No AoE account, real provider, deployment or phone is involved. Compatibility with a running AoE installation remains unverified.
