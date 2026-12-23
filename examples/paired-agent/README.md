# Outbound paired session agent

This reference process connects an existing provider session to a privately deployed Fleet service. It makes outbound requests only to the configured Fleet origin; it does not accept callback URLs or open a listener. Its provider module is trusted local code, chosen by the operator. It is not a production-ready adapter for a particular agent application.

Create a private JSON configuration at an absolute path, readable only by the agent user (mode 0600). Use a dedicated Cloudflare Access service token for the separately protected agent routes. `sessionId` and `generation` must be the provider's immutable identifiers for the exact existing session, supplied by its trusted local interface. `displayName` is the owner's spoken lowercase alias, at most 32 letters, digits or hyphen-separated segments. The state file must not exist when enrolling; it contains a device proof and must stay private.

```json
{
  "origin": "https://fleet.example.invalid",
  "clientId": "service-token-client-id",
  "clientSecret": "service-token-secret",
  "displayName": "atlas",
  "sessionId": "provider-session-id",
  "generation": "immutable-provider-generation",
  "stateFile": "/private/fleet-agent-state.json",
  "providerModule": "/private/provider.mjs"
}
```

Run `node examples/paired-agent/agent.cjs enroll /private/config.json` on the agent host and enter the resulting one-time code in the owner's authenticated Fleet account. The owner reviews the alias, session and generation and grants read-only access by default; follow-ups require explicit approval. After approval run the same command with `claim`, then `run`. The agent polls fixed same-origin routes using the private proof and Access service credential. Stop the process with Ctrl+C. The control process keeps pending requests in memory, so a restart can leave an instruction's delivery unconfirmed; do not repeat an ambiguous instruction without checking the provider.

The provider module exports `snapshot(sessionId, generation)` and returns `{sessionId,generation,state,canFollowUp,summary?}`. An optional `acceptIfGeneration({sessionId,expectedGeneration,message,idempotencyKey})` returns `{kind:'accepted'|'replayed',sessionId,generation,idempotencyKey,requestId,response?}`. The provider must atomically recheck the exact immutable generation, running state, its own authorization and revocation, and durable idempotency at acceptance. Omit it if the provider cannot guarantee those properties. A bounded response may be read aloud. Never use this interface to bypass approvals or revive sessions.

Revocation blocks new polls and rejects late results. It cannot recall an operation already delivered to an agent; the provider must enforce its own revocation at acceptance. The service identity, device proof and owner access are separate credentials. Do not log them or store them in a repository. Use the private deployment guide for Access policy and service-token setup. No external provider or network is needed to run `node --test examples/paired-agent/agent.test.cjs`.
