# Plugin pairing

Pairing has a local end-to-end browser fixture using the real control API, broker, and reference agent. See [Pairing browser acceptance](PAIRING-BROWSER.md) for the repeatable check and owner steps. Actual identity-provider ingress and physical-phone behavior remain unverified.

An agent starts a temporary pairing request. The signed-in Fleet owner enters its code, reviews the agent's self-reported name and session, and explicitly grants read-only access or the elevated follow-up permission. The owner can revoke access. Agent-supplied identity is not independently verified.

## Acceptance checklist

- [x] Synthetic tests cover agent-started short-lived, single-use requests and owner responses without the agent proof (5ecdb41, 04ca863).
- [x] Synthetic tests cover separate owner and service guards, expiry and invalid codes (12ef499, 5ecdb41, 04ca863).
- [x] Phone and desktop account UI shows untrusted identity before an explicit grant; read-only is the default and follow-up is separately chosen. Mock browser check and build passed (5fad4fc).
- [x] Fixture tests cover revocation and unavailable sessions; the owner UI reports errors and allows retry (04ca863, 5fad4fc). Production revocation races remain unverified.
- [x] Automated synthetic tests cover authorization, expiry, code reuse, scope, revocation and UI behavior; Linux loopback tests exercise the reference CLI (5ecdb41, 04ca863, c11f7a8).
- [ ] Document deployment and verify an end-to-end pairing on an actual phone and agent before calling it operational.

The store/controller fixture tests cover lifecycle, expiry and rate limits, separate guards, and active-list visibility (5ecdb41). Local Nest integration with synthetic agent transports covers two distinct paired sessions and voice routing (04ca863). This is offline fixture evidence; production ingress and real-device verification remain pending. No real credentials, provider calls, or hardware validation are implied by local tests.

## Operator setup (implementation in progress)

Configure the Fleet owner Access application and PostgreSQL first. Pairing is opt-in: add `FLEET_PLUGIN_OWNER_SUB`, `CF_ACCESS_AGENT_AUD`, and `CF_ACCESS_AGENT_CLIENT_ID` to the existing private server `.env` without replacing its secrets. `FLEET_PLUGIN_OWNER_SUB` is the verified owner's Access subject; `CF_ACCESS_AGENT_AUD` is a separate service-application audience, distinct from the owner's `CF_ACCESS_AUD`; and `CF_ACCESS_AGENT_CLIENT_ID` identifies the allowed service token. The service verifier also uses `CF_ACCESS_TEAM`. Recreate the control service to apply settings. Leave both agent values unset to disable pairing. Partial or conflicting settings fail startup.

Set up separate Access-protected ingress for the agent service identity and the owner-facing app. The service identity must only reach the agent pairing and paired transport operations; owner review and grant endpoints require the owner's existing session. Do not expose control directly or reuse the owner audience for service access. This is a single server setup, not a new Access application per agent. Keep the service token secret and agent proof in private files; never include them in an image, repository, shell history or logs. Revoking one pairing does not revoke the shared service credential.

The reference agent is under `examples/paired-agent`; its Linux loopback fixture is described below. The Android standalone app opens the same server UI; sign in, open **Account**, and review the code there. Actual phone navigation, service ingress, credential flow and end-to-end behavior remain unverified.

## Local reference agent

The reference provider stores bounded notes in `$HOME/.fleet-reference/notes.json` with owner-only permissions. It runs no shell commands and does not call a model. Use it only for a local demonstration: its local `followup` setting and idempotency check cannot atomically observe a remote server revocation across the network. Do not rely on it as a production authorization boundary.

On the agent's Linux account, initialize one fixed session; choose `read` instead of `followup` to disable note writes locally:

```sh
node examples/paired-agent/reference.mjs init notes-session generation-1 followup
```

Create a private JSON config file outside the repository using a private editor, then `chmod 600` it. Use the trusted HTTPS **agent service ingress** origin (no path), the service token ID and secret, a lowercase spoken alias such as `notes`, the same session and generation used above, and absolute paths for a new state file and the reference module:

```json
{
  "origin": "https://agent.example.invalid",
  "clientId": "<service-token-id>",
  "clientSecret": "<service-token-secret>",
  "displayName": "notes",
  "sessionId": "notes-session",
  "generation": "generation-1",
  "stateFile": "/home/agent/.fleet-reference-binding.json",
  "providerModule": "/opt/voice-fleet/examples/paired-agent/reference.mjs"
}
```

Replace all placeholders and use the actual absolute module location; these example paths are not installed automatically. The binding file must not already exist. Run the following as the same Linux account, substituting the config path without exposing its contents:

```sh
node examples/paired-agent/agent.cjs enroll /absolute/private-config.json
# Enter the displayed temporary code in the signed-in owner's Account page.
node examples/paired-agent/agent.cjs claim /absolute/private-config.json
node examples/paired-agent/agent.cjs run /absolute/private-config.json
```

Keep the displayed code, config, binding proof and notes private. A successful local follow-up says “Saved your note locally.” Stop the foreground process to stop polling. The reference state refuses reinitialization over an existing session; preserve or deliberately remove it only when no process uses it. A stale lock after an interrupted write requires operator inspection before removal.

Linux loopback tests exercise `enroll`, `claim` and `run` with synthetic service credentials and a mock server, and test session checks, private file mode and durable idempotency. They do not prove Cloudflare ingress, production revocation or a real phone. Run them with `node --test examples/paired-agent/reference.test.cjs examples/paired-agent/reference-cli.test.cjs`.

After the agent is claimed and running, say “Fleet, list sessions on paired,” “Fleet, check session notes on paired,” or “Fleet, tell session notes on paired to remember the login form.” Replace `notes` with the approved lowercase alias. The reference provider answers with its local note count or confirms a saved note. To revoke, open **Account → Paired agents** and select **Revoke** for that agent; an already running reference process should also be stopped. Do not treat a spoken response alone as proof of remote revocation.

## Paired agent SDK and lifecycle updates

The private `@fleet/agent-sdk` package provides the paired transport, CLI and TypeScript declarations. From a trusted release checkout, create a local tarball with `pnpm --filter @fleet/agent-sdk pack`; install the verified tarball with `npm install --offline -g /absolute/path/fleet-agent-sdk-0.1.0.tgz`. Use `fleet-agent enroll|claim|run /absolute/private-config.json` with the private configuration described above. The repository's `examples/paired-agent/agent.cjs` remains a compatibility entry point. See `packages/agent-sdk/README.md` for the library interface and provider contract. No public npm publication is implied.

A trusted provider may supply stable, session-bound event IDs, timestamps and fixed lifecycle labels. The agent sends only these labels over the proof-bound service path; raw CLI output is not sent as an announcement. Claude and Codex structured turn projections expose fixed labels, but they do not supply durable event identities or attach to an existing external session. A trusted integration must establish the exact session, generation, workspace, authorization and durable cursor; follow-up acceptance must atomically enforce its own revocation and idempotency. Do not treat projections as an independently authenticated provider bridge.

Events must be recent at ingestion, are deduplicated for their pairing, and are retained for at most 24 hours for delivery. Routine updates can wait for digest or snooze; blocked events can be announced immediately. Delivery rechecks the binding. A local synthetic two-provider paired test exercises projections, targeted status and follow-up, queued digest and revocation without a model, external provider, microphone or LiveKit. Real provider, ingress and hardware behavior remain unverified.
