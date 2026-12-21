# External session connector v1

Fleet can query existing sessions through a trusted backend adapter. The adapter owns the session, history, workspace and execution. This connector can list sessions, read progress and submit a follow-up to an existing session. Creating or reviving a session is outside this contract.

Construct `HttpSessionConnector({ baseUrl, token, timeoutMs })` in a trusted server process from operator-controlled configuration. Keep the bearer token server-side and restrict it to the allowed account and sessions. The configured URL may include a deployment path prefix. Fleet uses normal HTTPS certificate validation. Plain HTTP is limited to the literal loopback addresses `127.0.0.1` and `[::1]`. User input and backend responses must never supply the backend URL or token.

## Operator configuration

Control startup can inject the map returned by `loadConnectors()` into its external-session router. The loader returns an empty map when `FLEET_CONNECTORS_FILE` is unset. To configure it, set the variable to the absolute path of a regular JSON file owned by the account that reads it, with mode 600 or 400. In a container, mount it read-only and ensure the file's owner maps to the control process UID. Keep it outside the repository, release bundle and client configuration. An invalid file or entry fails the load. The loader accepts up to 64 KiB and refuses symlinks and group- or world-accessible files.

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

A future AoE driver can use the same exact ID-to-alias scope with an operator-configured, owner-authenticated Unix socket. It will begin read-only and require a separate supported driver. The current HTTP loader rejects other driver values.

## Wire protocol

Paths below are relative to the configured prefix. Every request carries `Authorization: Bearer <token>` and accepts `application/json`. Responses use UTF-8 JSON. A state is one of `idle`, `running`, `waiting`, `completed`, `failed` or `cancelled`.

| Operation | Request | Success |
| --- | --- | --- |
| List visible sessions | `GET /v1/sessions` | HTTP 200 with `{ sessions: [{ id, name, state, canFollowUp }] }` |
| Inspect progress | `GET /v1/sessions/progress?sessionId=<encoded ID>` | HTTP 200 with `{ sessionId, state, canFollowUp, summary? }` |
| Submit a follow-up | `POST /v1/sessions/follow-ups` with JSON `{ sessionId, message }` and an `Idempotency-Key` header | HTTP 202 with `{ sessionId, idempotencyKey, requestId }` |

Use the listed opaque `id` unchanged. It is unique within a connector. Display names can be ambiguous. A caller that selects a session by name must resolve a unique match within the explicitly selected connector before using its ID. Progress and follow-up responses must echo the exact ID. Follow-up receipts must also echo the key.

`canFollowUp` is a hint for the caller. The adapter must authenticate and authorize each operation and reject follow-ups when the identified session cannot accept them. Return 401 or 403 for denied access, 404 for an unavailable target, and 409 for a conflicting key or session state. Protect the exact ID and message together when recording an idempotency key. Deliver the same acceptance receipt for a replay of the same request, including after an ambiguous timeout, and reject reuse of that key with a different target or message. A 202 receipt confirms acceptance. Check progress separately for execution and completion.

## Bounds and failures

The client rejects redirects, invalid response shapes, mismatched receipts and duplicate list IDs. It accepts up to 1,000 sessions and 256 KiB of response data. IDs and display names are limited to 256 UTF-16 code units, summaries to 4,096 and messages to 8,192. Idempotency keys start with an ASCII letter or digit and contain up to 128 ASCII letters, digits, dots, underscores or hyphens.

Requests time out after five seconds by default and can be cancelled with an abort signal. The configured timeout must be between one millisecond and 30 seconds. The client sends no automatic retry. A caller retrying a follow-up must reuse the original ID, message and key. Connector errors carry a fixed error code and, when known, the HTTP status. Keep credentials, request content and raw error responses out of application logs.

The contract tests use a disposable loopback adapter and exercise both read and follow-up behavior without calling a provider.
