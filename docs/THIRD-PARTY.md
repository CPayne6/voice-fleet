# Connect a third-party agent

Choose the smallest interface that fits:

- **Paired SDK:** an external process initiates pairing and polls outward. Use it for an existing session on a self-hosted Fleet server with separate owner and agent Access ingress. The owner reviews the self-reported identity and grants read access or follow-up explicitly. This SDK is not the hosted device-enrollment protocol; for hosted local Claude/Codex use [Fleet Connect](QUICKSTART.md).
- **HTTP session adapter:** a trusted server-side adapter lists and checks existing sessions and can accept explicitly permitted, generation-pinned follow-ups. Fleet initiates requests to the configured adapter. See [session connectors](CONNECTORS.md) and the [adapter example](../examples/http-adapter/README.md), including its opt-in `node examples/http-adapter/conformance.cjs` check after building control.
- **Read-only query plugin:** expose predefined query actions for independent systems when Fleet should not steer a session. See [voice query plugins](PLUGINS.md).

## Paired SDK quickstart

The SDK is a private workspace package, not published on an npm registry. For a downloadable workflow artifact, see the [SDK distribution instructions](../packages/agent-sdk/README.md). Alternatively, from a trusted checkout at the intended release, create a tarball and transfer it through your trusted private artifact channel. Record and verify its checksum on the receiving host before installing:

```sh
pnpm install --frozen-lockfile
pnpm --filter @fleet/agent-sdk pack
sha256sum fleet-agent-sdk-0.1.0.tgz
# On the agent host, after comparing the trusted checksum:
npm install --offline /absolute/path/fleet-agent-sdk-0.1.0.tgz
```

The host needs Node 22+. The package exposes `createClient`, `transport`, `execute` and `runAgent`; see [SDK API and declarations](../packages/agent-sdk/README.md). An agent creates a client using its private service credential, enrolls its fixed session and generation, displays the temporary code, then claims and runs only after the signed-in owner approves. The SDK CLI is also available as `fleet-agent enroll|claim|run /absolute/private-config.json`. The [pairing guide](PLUGIN-PAIRING.md) shows the private configuration and reference provider.

Implement `snapshot(sessionId, generation)` for status. Implement `acceptIfGeneration` only if the provider itself atomically rechecks the exact session, generation, running state and authorization, and durably deduplicates the idempotency key. Owner follow-up consent is separate from provider authorization. Optional lifecycle events require stable IDs and contain fixed labels only; the SDK does not discover existing sessions, provide durable provider storage or authorize actions for you. Keep service credentials, pairing proof and state outside source and logs. Revocation stops later operations but cannot recall an action already delivered. A poll is one-shot: a lost poll response cannot be recovered or safely replayed. Result acknowledgement retries use the same result; if confirmation remains unavailable, the outcome is unknown. Inspect the provider before sending again.

## Offline integration check

On Linux with Node 22, pnpm, npm and Git:

```sh
pnpm install --frozen-lockfile
pnpm build
node infra/third-party-check/run.cjs
```

The opt-in check packs the SDK, installs it in a temporary application outside the repository, and starts real local control code with PGlite, simulated owner and agent sign-in, and two synthetic provider processes. It tests status, an exact selected-session instruction and reply, a dropped successful result acknowledgement and retry without rerunning the provider, a temporary event failure and retry, a subsequent status request, and revocation denial. Temporary files and loopback services are removed. It makes no live provider or identity-service calls and does not exercise a phone, LiveKit, hosted deployment or production database.
