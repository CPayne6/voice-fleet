# Add a Fleet launcher

The management API creates an empty environment. A separately paired agent handles conversation, status and completion. A launch receipt grants no agent access. A matching display name never pairs an agent.

## Run the same check for two launchers

From the repository root with dependencies installed and Node 22 available, run

```sh
pnpm exec tsc -b apps/control
node --test examples/provisioner/contract.test.cjs
```

The [fixtures](contract.test.cjs) use Fleet's real HTTP and AoE clients. The HTTP example allocates an empty scratch workspace in memory. The AoE example runs a simulated structured daemon on a temporary Unix socket on Linux. On Windows it redirects socket requests to a loopback HTTP server and simulates POSIX owner checks and exclusive marker files. Neither starts a coding agent or reads a repository.

Both run [checkLauncher](contract.cjs). The check verifies one creation across retries, rejects key reuse with a different name, refuses unauthorized projects and extra request fields, and checks that managers cannot inspect, list or message agents. It drives a transcript through Fleet before, during and after a separate simulated plugin binding. Only the bound plugin receives the instruction. Real account approval and event isolation are covered by [the control integration test](../../apps/control/src/environment-voice.test.ts).

## Connect a third launcher

1. For an HTTP provider, adapt the [Node request handler](http.cjs) behind authenticated HTTPS. Supply `authenticate(token)` returning an active grant with `account`, immutable grant `version`, allowed `projects` and `canProvision: true`. Bind each credential to one owner. Configure [Fleet's private connector settings](../../docs/CONNECTORS.md) for the same project aliases.
2. Implement `createOnce({account, version, project, name, idempotencyKey})`. Recheck authorization at creation. Resolve each alias to a fixed workspace and tool on your backend. Never accept client-selected paths, prompts, arguments or commands. Persist a unique reservation per account, grant and key before allocating. Reuse the original receipt for the identical request or return `null` for conflict. Reject changed requests and uncertain retries. The scratch fixture's in-memory map only lasts for one test.
3. Return opaque `sessionId` and `requestId` values. The sample accepts letters, digits, underscores and hyphens up to 128 characters. Fleet sends only `project` and `name` to `POST /v1/environments/provision` with an `Idempotency-Key` header. The handler echoes the request fields and key with the two IDs in a 202 response.
4. Add a disposable fixture using the same project and aliases. Pass `fresh` to construct a new connector over the same isolated backend and `creations` to count actual allocations. A native adapter can implement [SessionConnector](../../packages/fleet/src/session-connector.ts) directly with the same capabilities and denials.

```js
const { checkLauncher } = require('./contract.cjs');
await checkLauncher({
  fresh: () => fixture.newConnector(),
  creations: () => fixture.allocations.length,
});
```

5. In the newly created agent, explicitly link Fleet Connect and approve the intended account and permissions. Use [the paired voice commands](../../docs/VOICE.md#run-an-agent-in-a-configured-environment) to address it. The manager has no channel for reporting task outcomes.
