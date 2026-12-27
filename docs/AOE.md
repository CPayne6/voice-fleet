# Agent of Empires sessions

Fleet can read selected existing sessions from [Agent of Empires v1.30.0](https://github.com/agent-of-empires/agent-of-empires/releases/tag/v1.30.0). AoE manages the sessions, working directories, worker limits and approvals. Control loads the read-only adapter from [private connector settings](CONNECTORS.md#private-read-only-aoe-process) at startup. Without a configuration file it stays off. Fleet never starts a daemon.

## Opt-in management environment

The separate `aoe-environment` driver discovers structured Agent Client Protocol (ACP) sessions on a trusted private host. See the [settings example](CONNECTORS.md) for the connector entry. Leave the existing `aoe` driver in place for fixed read-only aliases. Neither driver starts an AoE daemon. Both require the private socket permissions below.

1. Use a dedicated AoE profile with trusted projects, tools, hooks and independent approval policies. Run the control process under the same Linux UID as the daemon, isolated from untrusted clients. Never mount the socket in a public service.
2. Provision an empty persistent `stateDirectory` owned by that UID with mode 0700. Use canonical absolute paths without symlinks. Each allowed project needs a unique lowercase spoken name, exact directory and configured ACP tool. Use short, unique session titles such as `login` or `mobile-tests`. Titles containing spaces or punctuation other than internal hyphens are omitted.
3. Enable `allowStart` and `allowFollowUp` independently where appropriate. Both default to false. Starts use a server-selected directory and tool, an explicit title and a single initial instruction. Fleet never requests automatic approval, a custom shell command or a terminal fallback. Permission enforcement remains with the configured agent and its sandbox.
4. For example, say “Fleet, start agent login on local for project atlas to check the tests” and confirm when prompted. List active sessions and check progress before sending another instruction. A receipt confirms admission only. A queued instruction can run after the current turn.

The [v1.30.0 API](https://github.com/agent-of-empires/agent-of-empires/blob/v1.30.0/docs/api.md) and [wire types](https://github.com/agent-of-empires/agent-of-empires/blob/v1.30.0/aoe-daemon-client/src/wire.rs) define the three operations used here. Fleet reads `GET /api/sessions?state=live`, starts via `POST /api/sessions` with `view=structured`, and submits text via `POST /api/sessions/{id}/acp/prompt` with `no_revive=true`. Each mutation reserves a unique empty marker in the state directory before dispatch. Duplicate keys fail even after a restart. Preserve this directory across upgrades. After a timeout or a lost response inspect AoE before issuing a new command. No instruction text is stored in these markers.

**Scope of consent.** Enable follow-ups only if you authorize the AoE session itself, including changes to its underlying ACP conversation during delivery. Fleet checks the daemon epoch, lifecycle generation, agent, project, title and ACP session ID before sending and checks for identity changes again before reporting success. Only live, non-dormant ACP workers in Idle or Running state without pending approvals qualify. An intervening change or queued turn cannot be locked by this API. A post-send conflict cannot recall a message. If the underlying conversation must never change, leave follow-ups disabled. The experiment below details the limitation.

Run `pnpm exec tsc -b packages/fleet` and `node --test packages/fleet/dist/aoe-environment.test.js` for offline management checks using synthetic daemon responses and no provider credentials.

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

## Structured follow-ups remain disabled

A separate [CI-only probe](../infra/check-aoe/structured.cjs) in the same disposable host uses the real daemon with a [scripted ACP v1 worker](../infra/check-aoe/fixture.cjs). The probe calls the upstream Unix API directly. Fleet's connector never issues these writes. There are no provider credentials, terminal keystrokes or model calls. Only the fixture reads retained synthetic events.

| Tested on v1.30.0 | Result |
| --- | --- |
| Target one managed child by opaque ID | Only its ACP conversation receives the prompts. |
| Repeat the same prompt ID during a turn | AoE replays the receipt. The worker sees one delivery. |
| Send another prompt while busy | This worker has no steering capability. AoE queues the second prompt and delivers it once after the first finishes, including when the queued request is retried. |
| Send with `no_revive: true` after explicit stop | A fresh ID gets HTTP 409 with `no_revive`. A previously admitted ID gets a replayed HTTP 202 without restarting the worker. |
| Use that same flag on an ignored child | AoE returns HTTP 202, clears Ignore and delivers the prompt. |
| Explicitly restart a stopped worker | A successful `session/load` preserves the ACP conversation. A [rejected load](https://github.com/agent-of-empires/agent-of-empires/blob/v1.30.0/src/acp/acp_client/connection/establish.rs#L690-L733) creates a different ACP conversation under the same AoE ID. The daemon records `SessionContextReset` in retained history. The fixture sends nothing to the replacement. |

These results characterize the pinned version. An HTTP 202 can mean queued or replayed. It does not prove the intended agent acted. The [retry contract](https://github.com/agent-of-empires/agent-of-empires/blob/v1.30.0/docs/api.md) retains only the newest 1,000 delivered or cleared IDs per session, plus unresolved delivery outcomes.

The [HTTP prompt handler](https://github.com/agent-of-empires/agent-of-empires/blob/v1.30.0/src/server/api/acp/prompt.rs#L164-L173) accepts a retry ID and a no-revival flag. It treats the caller as an owner who may clear Ignore. The [MCP structured send path](https://github.com/agent-of-empires/agent-of-empires/blob/v1.30.0/src/server/mcp/control.rs#L693-L703) refuses ignored targets but supplies neither a retry ID nor a no-revival guard. The [plugin turn path](https://github.com/agent-of-empires/agent-of-empires/blob/v1.30.0/src/server/plugin_session_api.rs#L695-L739) permits waking a worker.

None of these operations atomically requires an authorized, active, non-ignored target bound to the expected ACP conversation while deduplicating a caller-supplied ID. An earlier list check can go stale, and a later reset event cannot prevent misdelivery. For strict conversation isolation keep follow-ups disabled pending an upstream operation that checks all those conditions at admission and again before delayed delivery.
