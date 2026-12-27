# External session connector v1

Fleet can query sessions through a trusted backend adapter. The adapter owns the session, history, workspace and execution. The original `http` and `aoe` drivers keep their fixed session allowlists. [Management environments](#management-environments) opt into project discovery and can separately authorize starting an agent and sending a follow-up.

Construct `HttpSessionConnector({ baseUrl, token, timeoutMs })` in a trusted server process from operator-controlled configuration. Keep the bearer token server-side and restrict it to the allowed account and sessions. The configured URL may include a deployment path prefix. Fleet uses normal HTTPS certificate validation. Plain HTTP is limited to the literal loopback addresses `127.0.0.1` and `[::1]`. User input and backend responses must never supply the backend URL or token.

To connect a different sandbox, start with the [Node HTTP adapter example and offline tests](https://github.com/CPayne6/voice-fleet/tree/main/examples/http-adapter). It plugs into an existing backend and defaults to read-only access.

## Operator configuration

Control loads connector settings at startup and passes them to its voice router. With no `FLEET_CONNECTORS_FILE`, external connectors are off. To configure them, set the variable to the absolute path of a regular JSON file, with mode 600 or 400, readable by the control process. Keep it outside the repository, release bundle and client configuration. An invalid file or entry prevents startup. The loader accepts up to 64 KiB and refuses symlinks and group- or world-accessible files.

Use this shape in the private file, replacing the example origin, credential and opaque IDs.

```json
{
  "connectors": [
    {
      "name": "work",
      "driver": "http",
      "baseUrl": "https://backend.example.invalid/fleet",
      "token": "<backend-bearer-token>",
      "sessions": [
        { "id": "<opaque-id-for-review>", "alias": "review" },
        { "id": "<opaque-id-for-build>", "alias": "build", "allowFollowUp": true }
      ]
    }
  ]
}
```

Names and aliases start with a lowercase ASCII letter and use at most 32 lowercase letters, digits or hyphens. Hyphens separate nonempty segments. Connector names must be unique. Each connector maps distinct opaque IDs to distinct spoken aliases. Fleet returns only scoped sessions and uses the locally configured alias in place of the provider's display name. A timeout can be set per connector with `timeoutMs`.

Read access is the default. Use `allowFollowUp: true` only with a trusted adapter that atomically verifies the exact session is still running, honors its existing authorization and approval gates, and refuses to revive or queue work for an inactive session. Fleet checks for `running` and `canFollowUp` before handing off the message and blocks explicit approval and destructive instructions. The adapter must enforce its policy when accepting the request because state can change after the check. Approval and revival have no connector operation.

### Pin a conversation for writes

For providers that support guarded reads, add the exact provider-issued generation to the private HTTP session entry. A generation identifies one conversation and workspace. Obtain it through a trusted operator interface. Never derive it from the latest session listing or a spoken command. Omit `allowFollowUp` or set it to `false` for read-only monitoring, even when the provider reports that the session accepts follow-ups.

```json
{ "id": "<opaque-id>", "alias": "build", "expectedGeneration": "<opaque-generation>" }
```

Enable `requireGeneration: true` in the corresponding [example adapter grant](../examples/http-adapter/README.md) first. The grant supplies the read echo and rejects ordinary writes. Change the private Fleet setting and restart control. To enable guarded writes, explicitly opt in on both sides and use an adapter that supports guarded follow-ups. Until both ends agree, writes fail closed. Updating a pin for a replacement is an explicit operator action. Keep old requests bound to their original generation.

For pinned entries Fleet also requires an exact generation echo in both list and progress responses. A missing or different echo hides the alias from the list or makes its status unavailable. Reconnecting preserves the configured pin. Fleet speaks only configured aliases and fixed state labels. Update the adapter to provide both read echoes before using a pin. Unpinned entries keep ordinary v1 reads and writes. Use unpinned writes only when the provider guarantees immutable targets. The original `aoe` driver remains read-only.

### Compose

For Compose with an HTTP adapter, add a private local override to the existing file set. This mounts only the operator's configuration file and grants access only to the control process. Set `FLEET_CONNECTORS_HOST_FILE` to the absolute host path and ensure the file's owner maps to the control container UID. The adapter URL must be reachable from control. A loopback address inside the container refers to the container itself.

```yaml
services:
  control:
    environment:
      FLEET_CONNECTORS_FILE: /run/fleet/connectors.json
    volumes:
      - type: bind
        source: ${FLEET_CONNECTORS_HOST_FILE:?Set the private host file path}
        target: /run/fleet/connectors.json
        read_only: true
        bind:
          create_host_path: false
```

### Private read-only AoE process

Use the `aoe` driver with the Agent of Empires v1.30.0 Unix API only when the control process is private and runs under the daemon owner's Linux UID. Set `socketPath` to the absolute socket path inside a directory owned by that UID with mode 700. The socket must have mode 600 and the path must resolve without symlinks. Fleet reads the live session snapshot and maps only the configured IDs. Follow-ups are disabled and the AoE schema rejects `expectedGeneration`, `allowFollowUp`, `token` and `baseUrl`.

```json
{
  "connectors": [{
    "name": "local",
    "driver": "aoe",
    "socketPath": "/run/user/1000/aoe/api.sock",
    "sessions": [{ "id": "<opaque-aoe-id>", "alias": "review" }]
  }]
}
```

Keep the raw AoE daemon socket out of publicly reachable containers, including control behind a public Access hostname. A read-only file mount does not restrict requests through a Unix socket. For a containerized or public-facing control service, use a trusted, separately hosted HTTP adapter that exposes only the intended session operations. The bundled deployment adds no connector or daemon socket mounts.

With a configured connector, say “list sessions on work” or “check session review on work” using the configured names. “Tell session build on work to check the tests” requires an opted-in, running HTTP session.

## Management environments

An environment is a backend that can manage more than one agent. Its name is the voice destination. Use the same private file as above on the single-owner server. Environments require a configured Access verifier and a pinned `FLEET_PLUGIN_OWNER_SUB` matching the verified account subject. Hosted accounts do not inherit this machine's configuration. The name `paired` is reserved. Continue to use the ordinary plugin for a single linked conversation.

Each entry below is independent. Use only the entry for your backend. Both write switches default to false. The example explicitly allows starts on the HTTP service and leaves AoE read-only. Grant writes only to projects with a suitable execution sandbox and independent tool permissions.

```json
{
  "connectors": [
    {
      "name": "lab",
      "driver": "http-environment",
      "baseUrl": "https://backend.example.invalid/fleet",
      "token": "<project-scoped-bearer-token>",
      "projects": ["atlas"],
      "allowStart": true,
      "allowFollowUp": false
    },
    {
      "name": "local",
      "driver": "aoe-environment",
      "socketPath": "/run/user/1000/aoe/api.sock",
      "stateDirectory": "/home/operator/.local/state/fleet/aoe",
      "profile": "default",
      "projects": [{"name":"atlas","path":"/home/operator/work/atlas","tool":"codex"}]
    }
  ]
}
```

For [Agent of Empires](https://github.com/njbrake/agent-of-empires) use a private Linux process with the same socket restrictions described above. Provision a separate owner-only state directory with mode 700 for request records. Map each project to a trusted directory and a provider that supports structured ACP operations. The server sets the profile, directory and tool. Voice input supplies only the project alias, session name and instruction. A generation check can detect a changed session before dispatch, but cannot make a separate daemon state change atomic.

1. Say “Fleet, list environments” and “Fleet, describe environment lab.”
2. Say “Fleet, start agent build on lab for project atlas to check the tests.”
3. Within 30 seconds, from the same phone, say “Fleet, confirm start build on lab.”
4. Say “Fleet, list sessions on lab” or “Fleet, check session build on lab.” If a start is unconfirmed, check before trying again.
5. With follow-ups explicitly enabled and the target accepting them, say “Fleet, tell session build on lab to check the login flow.”

### Implement another environment

Implement [SessionConnector](../packages/fleet/src/session-connector.ts) or expose its HTTP mapping below. The connector's `capabilities` contain a read-only list of allowed project aliases, `canStart` and `canFollowUp`. Fleet derives this ceiling from trusted settings, never from a reply. `listSessions()` discovers eligible sessions, `inspectProgress(id)` reads state, and `sendFollowUp(id, {message, idempotencyKey, expectedGeneration})` targets one generation. `startSession({project, name, message, idempotencyKey})` returns `{sessionId, requestId, idempotencyKey}`. Every method accepts an optional final `{signal}`.

Use an HTTP bearer grant bound to one account and the exact approved projects. The environment extends the v1 routes below with the following requirements.

- Include `project` and a nonempty `generation` in each session row and progress reply. The session name and project must be lowercase aliases as defined above. Never expose private titles or directory paths. Out-of-scope projects are hidden from discovery. Progress outside the grant is denied.
- For starts, accept only an authorized project, a fresh session name and a message. Resolve the workspace and tool from trusted backend configuration. Atomically reserve the name and bind the key to the grant, operation, project, name and message. Return the original receipt on identical replay. Reject conflicts with 409. Never launch the job twice.
- Support only guarded follow-ups in environment mode. The HTTP client rechecks progress, requires a running session and checks the expected generation. The backend must atomically enforce the grant, live project, session ID, immutable generation and writable state at acceptance. Rotate the generation when the workspace, project or conversation changes.

Example start exchange for `lab` after voice confirmation, relative to the configured prefix. A 202 means accepted. Execution and completion are separate.

```http
POST /v1/sessions HTTP/1.1
Authorization: Bearer <project-scoped-bearer-token>
Content-Type: application/json
Idempotency-Key: turn-42

{"project":"atlas","name":"build","message":"check the tests"}
```

```http
HTTP/1.1 202 Accepted
Content-Type: application/json

{"project":"atlas","name":"build","sessionId":"s1","requestId":"r1","idempotencyKey":"turn-42"}
```

The response must echo the exact project, name and key. The [loopback provider tests](../packages/fleet/src/session-connector.test.ts) exercise this exchange, mismatched receipts, guarded writes and denied projects using [Node's built-in fetch](https://nodejs.org/api/globals.html#fetch). The fixed-session example does not enable starts.

## Wire protocol

Paths below are relative to the configured prefix. Every request carries `Authorization: Bearer <token>` and accepts `application/json`. Responses use UTF-8 JSON. A state is one of `idle`, `running`, `waiting`, `completed`, `failed` or `cancelled`.

| Operation | Request | Success |
| --- | --- | --- |
| List visible sessions | `GET /v1/sessions` | HTTP 200 with `{ sessions: [{ id, name, state, canFollowUp, generation? }] }` |
| Inspect progress | `GET /v1/sessions/progress?sessionId=<encoded ID>` | HTTP 200 with `{ sessionId, state, canFollowUp, summary?, generation? }` |
| Submit a follow-up | `POST /v1/sessions/follow-ups` with JSON `{ sessionId, message }` and an `Idempotency-Key` header | HTTP 202 with `{ sessionId, idempotencyKey, requestId }` |
| Submit a guarded follow-up | `POST /v1/sessions/guarded-follow-ups` with JSON `{ sessionId, message, expectedGeneration }` and an `Idempotency-Key` header | HTTP 202 with `{ sessionId, generation, idempotencyKey, requestId }` |

The guarded request requires a nonblank generation up to 256 UTF-16 code units, without control characters or unpaired surrogates. Compare it exactly and echo the accepted value in `generation`. Fleet rejects missing or mismatched echoes and never retries on the ordinary route. Return 409 on a generation mismatch. A receipt mismatch can follow actual acceptance, so inspect the original provider before considering another instruction.

For a guarded grant, return `generation` from the same authorized provider snapshot as each listed session or progress response. Never reuse a generation for a different conversation or workspace under the same ID, including after grant reassignment. Ordinary v1 reads can omit this field.

Use the listed opaque `id` unchanged. It is unique within a connector. Display names can be ambiguous. A caller that selects a session by name must resolve a unique match within the explicitly selected connector before using its ID. Progress and follow-up responses must echo the exact ID. Follow-up receipts must also echo the key.

`canFollowUp` is a hint for the caller. The adapter must authenticate and authorize each operation and reject follow-ups when the identified session cannot accept them. Return 401 or 403 for denied access, 404 for an unavailable target, and 409 for a conflicting key or session state. Protect the exact ID and message together when recording an idempotency key. Deliver the same acceptance receipt for a replay of the same request, including after an ambiguous timeout, and reject reuse of that key with a different target or message. A 202 receipt confirms acceptance. Check progress separately for execution and completion.

## Bounds and failures

The client rejects redirects, invalid response shapes, mismatched receipts and duplicate list IDs. It accepts up to 1,000 sessions and 256 KiB of response data. IDs and display names are limited to 256 UTF-16 code units, summaries to 4,096 and messages to 8,192. Idempotency keys start with an ASCII letter or digit and contain up to 128 ASCII letters, digits, dots, underscores or hyphens.

Requests time out after five seconds by default and can be cancelled with an abort signal. The configured timeout must be between one millisecond and 30 seconds. The client sends no automatic retry. A caller retrying a follow-up must reuse the original ID, message and key. Connector errors carry a fixed error code and, when known, the HTTP status. Keep credentials, request content and raw error responses out of application logs.

The contract tests use a disposable loopback adapter and exercise both read and follow-up behavior without calling a provider.

For an offline, reusable integration check using Fleet's real HTTP client and
voice router, see the [HTTP adapter conformance harness](../examples/http-adapter/README.md#offline-conformance-check).
It accepts a trusted disposable loopback fixture and never requires a live
provider. It does not certify a production provider's atomic authorization or
receipt durability.
