# Agent of Empires sessions

Fleet can read selected existing sessions from [Agent of Empires v1.30.0](https://github.com/agent-of-empires/agent-of-empires/releases/tag/v1.30.0). AoE manages the sessions, working directories, worker limits and approvals. Control loads the read-only adapter from [private connector settings](CONNECTORS.md#private-read-only-aoe-process) at startup. Without a configuration file it stays off. Fleet never starts a daemon.

## Empty session provisioning

The `aoe-environment` driver provides a single opt-in operation. It asks the private Agent of Empires daemon to create a fresh, empty structured session. The preexisting `aoe` driver remains separate and read-only. Neither driver sends instructions to an agent.

1. Run Fleet as the daemon owner on a trusted Linux host. Use a dedicated AoE profile and operator-approved projects, startup hooks, sandbox and tool permissions. The private socket requirements below apply. Pre-create an owner-only state directory with mode 0700 and preserve it across upgrades.
2. Follow the [configuration and voice examples](CONNECTORS.md#provisioning-environments). Map each lowercase spoken alias to a unique canonical directory and a trusted ACP-capable tool. Set `allowProvision: true` explicitly. No other write permission is available.
3. Use the confirmed start command without any task. Fleet checks for a duplicate title and sends only the configured profile, directory, agent, structured view, selected title and a retry key. There is no initial prompt, terminal fallback, automatic tool approval, or request to import a previous conversation. The manager never exposes the daemon's session list to the phone.
4. Check the returned receipt before assuming a session exists. Each creation request reserves an exclusive empty marker in the private state directory. A timeout may follow actual creation. Inspect AoE before issuing a new request. Reconnecting does not clear the reservation.

The implementation uses the [v1.30.0 API](https://github.com/agent-of-empires/agent-of-empires/blob/v1.30.0/docs/api.md) and [official request and response types](https://github.com/agent-of-empires/agent-of-empires/blob/v1.30.0/aoe-daemon-client/src/wire.rs). Only `GET /api/sessions?state=live` and `POST /api/sessions` are needed. The private socket offers much broader access to its owner. Keep it out of public containers.

### Connect the new agent separately

Install [Fleet Connect](../packages/fleet-connect/PLUGIN.md) in the actual coding client's profile on the agent host. The client must use that same profile and plugin directory when launched under AoE. Verify the account, home directory, provider configuration, Node.js 22 availability and Fleet device origin for that process. A separate container, user or workspace can have a different plugin installation. Do not copy an existing session's credentials or conversation ID.

A structured ACP adapter may not run native plugins or supply the host identity Fleet needs. Claude Code requires its session hook and Codex requires a host-provided thread ID. Verify that the actual client exposes Fleet Connect, then link that chat, approve its permissions and ask it to listen. If the host cannot provide a stable chat identity, use a supported native client instead. Provisioning cannot force the plugin to load or register an agent. It never substitutes an AoE session ID for an approved Fleet connection.

## Fixed read-only adapter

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

All rows have `canFollowUp: false`. Follow-ups fail locally without contacting AoE.

## Verification

Run `pnpm exec tsc -b packages/fleet` and `node --test packages/fleet/dist/aoe-connector.test.js` for synthetic responses and, on Unix, a temporary mock socket.

The [hosted Ubuntu rehearsal](../.github/workflows/aoe-rehearsal.yml) verifies the upstream v1.30.0 Linux amd64 archive against the release SHA-256. It starts `aoe serve --core-only --foreground` in a non-root container with an empty temporary home and no external network. The upstream CLI creates two disposable terminal sessions with ordinary shells. No coding provider is installed.

Fleet loads a private configuration that names only one of those IDs. The other session's title matches the spoken alias. The test checks list and progress against the intended ID, rejects lookups by title and hidden ID, and denies a follow-up. It observes the HTTP client during these Fleet operations and requires exactly two GETs to the live endpoint over the owner socket. This covers daemon compatibility for shell sessions. It does not establish provider-backed agent behavior, voice recognition, host deployment or write safety.

The [structured rehearsal](../infra/check-aoe/structured.cjs) uses the pinned daemon and a [scripted ACP worker](../infra/check-aoe/fixture.cjs) in the same offline container. It checks empty provisioning, denied manager operations, one creation across reconnect and absence of agent prompts. This does not test native plugin discovery or live providers.

AoE v1.30.0 can [replace a conversation after a rejected load](https://github.com/agent-of-empires/agent-of-empires/blob/v1.30.0/src/acp/acp_client/connection/establish.rs#L690-L733) under the same daemon ID. Its [prompt handler](https://github.com/agent-of-empires/agent-of-empires/blob/v1.30.0/src/server/api/acp/prompt.rs#L164-L173) cannot atomically bind a request to a specific underlying conversation at delivery. Fleet therefore never uses that endpoint.
