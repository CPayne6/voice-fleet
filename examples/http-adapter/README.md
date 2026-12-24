# Connect an existing sandbox to Voice Fleet

Use [adapter.cjs](adapter.cjs) inside your trusted Node 22 backend. It is a
[Node HTTP request listener](https://nodejs.org/api/http.html#httpcreateserveroptions-requestlistener).
It does not open a port. Your sandbox keeps its existing workspaces, history,
approvals and execution policy.

## Start with status only

1. Mount the handler in your existing authenticated HTTPS backend. Strip the
   configured path prefix before dispatch so it receives `/v1/sessions` and
   its subpaths. Use a raw Node request stream before any body parser.
2. Supply a verifier for a dedicated server-to-server bearer credential. Use
   your existing authentication library. Resolve each credential to a grant
   covering one account and a short list of specific session IDs.
3. Connect your provider's read operation. Leave out `acceptIfRunning` to
   keep writes disabled. Set [Fleet's private connector file](../../docs/CONNECTORS.md#operator-configuration)
   to use the same IDs, credential and HTTPS prefix. Give Fleet a spoken
   alias for each session.
4. Say “list sessions on work” or “check session review on work” with the
   example connector and alias names.

```js
const { createAdapter } = require('./adapter.cjs');

const handler = createAdapter({
  authenticate: token => identity.verifyFleetGrant(token),
  provider: {
    read: targets => sandbox.readAuthorizedSnapshots(targets),
  },
});
```

Here `identity` and `sandbox` are your backend's integrations. The verifier
returns null for an invalid, expired or revoked token. A valid grant has this
shape, with all values supplied by your trusted backend.

```json
{
  "accountId": "team-one",
  "grantId": "fleet-reader",
  "sessions": [
    { "sessionId": "opaque-id", "generation": "original-binding", "name": "review" }
  ]
}
```

Each read target contains the account and grant IDs plus the session fields
and a boolean `allowFollowUp` that defaults to false. Recheck access and return
an array of authorized snapshots. Each row needs `accountId`, `sessionId`,
`generation`, a [v1 state](../../docs/CONNECTORS.md#wire-protocol),
`ignored: false` and `canFollowUp`. Omit unavailable sessions. Progress
returns state only. The adapter never sends raw provider titles or history.

Use an immutable binding for each conversation and workspace. Pin its
`generation` in the grant. Never derive it from whatever is currently running.
If your provider recycles IDs, issue a new opaque Fleet ID for each generation.
Give replacements a new grant entry and update Fleet's allowlist explicitly.

## Enable follow-ups only with atomic provider support

Add `allowFollowUp: true` on both sides and implement
`provider.acceptIfRunning(command)` only if the provider can meet these rules.
The command includes the same target fields as a read, plus `message`,
`idempotencyKey` and `noRevive: true`.

- Recheck the grant and the provider's own authorization and approval rules.
  A follow-up cannot grant an approval.
- In one provider transaction, reserve the key within the account and grant.
  Compare the exact ID, generation and message. Replay an existing receipt
  without delivering again, even after a lost response. Conflicting input
  must fail. Keep receipts durable across restarts and replicas.
- For new work, require the exact active conversation, running and accepting
  messages, with no ignore, stop or approval hold. Commit the receipt and
  provider handoff together. If delivery is delayed, check the binding,
  access and state again before delivery. Never launch, resume, switch
  sessions or send commands to a terminal.

Return `{ kind, sessionId, generation, idempotencyKey, requestId }` with kind
`accepted` or `replayed`. The same key and input get the same request ID.
For refusals return `{ kind }` with `denied`, `not-found` or `conflict`.
A 202 response confirms acceptance only. If your API offers only a status
read followed by an unconditional send, keep it read-only.

Keep the bearer credential in the provider and Fleet backend only. Exclude
request headers, query strings, bodies and upstream errors from logs. Apply
normal request timeouts and rate limits at your existing ingress.

## Pin a conversation generation

For each pinned grant entry set `requireGeneration: true` and an immutable
`generation`. Configure the same value as `expectedGeneration` in Fleet.
Leave `allowFollowUp` unset or false on both sides for read-only monitoring.
To opt in to guarded writes, set `allowFollowUp: true` on both sides and
implement `provider.acceptIfGeneration(command)` for the separate
`POST /v1/sessions/guarded-follow-ups` route. A pinned grant denies ordinary
writes. Unpinned grants retain the existing API and reject guarded requests.

List and progress include the authorized provider row's generation for a
pinned grant. Fleet suppresses a pinned alias or status when the value is
missing or differs from its own pin. Use the generation from the same read
as the status, and never reuse a generation for a replacement conversation.

Apply the same atomic rules as above. Inside the transaction, compare
`command.expectedGeneration` exactly with the authenticated grant generation
and the actual provider conversation before both new acceptance and receipt
replay. Refuse stale bindings even if a previous receipt exists. Keep the
original generation with every receipt and reject key reuse for a different
generation. Return the accepted generation from that receipt. Never copy the
requested value into a receipt without validation. The HTTP adapter's initial
check alone cannot prevent a race during handoff.

## Offline conformance check

From the repository root after installing dependencies, run

```sh
pnpm exec tsc -b apps/control
node --test examples/http-adapter/adapter.test.cjs
```

[The tests](adapter.test.cjs) run the production client over temporary
loopback HTTP. The mock provider models atomic admission in one synchronous
step. Its in-memory receipts disappear when the process exits. Do not use
that fixture as a production queue or receipt store.

The reusable conformance harness exercises the actual Fleet HTTP client and
voice routing against an isolated adapter fixture. From the repository root:

```sh
pnpm exec tsc -b apps/control
node examples/http-adapter/conformance.cjs
node --test examples/http-adapter/conformance.test.cjs examples/http-adapter/adapter.test.cjs
```

To check your own integration, pass the path to a **trusted local fixture
module**: `node examples/http-adapter/conformance.cjs ./path/to/fixture.cjs`.
Export `async startFixture()` returning `{ baseUrl, token, ids, deliveries,
close }`. The URL must use literal loopback HTTP (`127.0.0.1` or `[::1]`);
`token` is a synthetic credential and `close()` disposes the listener.
`ids` contains five distinct synthetic IDs: `write`, `other`, `read`,
`ambiguous1`, and `ambiguous2`. The first two are running and accept
follow-ups, `read` is running and read-only, and the last two are running
with the same display name `shared`. Their other names are respectively
`atlas`, `beta`, and `readonly`. `deliveries()` returns a fresh array of
`{sessionId, message}` accepted by the fixture, initially empty. See
[conformance-fixture.cjs](conformance-fixture.cjs) for a complete example.

Use a disposable provider and workspace: the harness intentionally submits
synthetic follow-ups. It checks exact routing, ambiguity, read-only denial,
concurrent duplicate receipts, conflicting keys, denied access, and Fleet's
rejection of malformed responses and duplicate IDs. These tests cannot prove
that a real provider atomically enforces authorization, durable idempotency,
or its approval policy; verify those separately in the provider integration.
The module is executable code, so only run fixtures you trust.
