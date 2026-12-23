# Voice query plugins

Voice plugins let Fleet query a target in an independent system through a
trusted adapter. A plugin can describe an agent session, build, or other
named resource using a fixed state. Fleet keeps the adapter URL, credential,
and target identifiers in Control. The phone sends voice commands through
the existing Fleet connection.

Try “list plugins”, “describe plugin work”, “ask work for status of atlas”,
or “ask builds for health of release”. Plugin, action, and target aliases
are single lowercase slugs. The operator chooses which targets are
available under each action. Fleet matches each alias exactly in its scope.

Plugins are read-only. Use the [external session connector](CONNECTORS.md)
for session discovery and optional guarded follow-ups to an existing
conversation.

## Sign in and connect

Open `/login.html` through the private Fleet hostname. Cloudflare Access
handles sign-in before Fleet serves the page. The portal shows the verified
owner, a way into Fleet and a [Cloudflare sign-out link](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/).
There is no public registration or local password form. Signing out of
the browser leaves the owner's saved plugin choices intact.

1. In **More tools → Connected apps**, check each action and target. Select
   **Connect** separately for each preconfigured manager.
2. Say “list connected apps” and “describe app work”. If both managers have
   Atlas, say “ask work for status of atlas” or “ask home for status of atlas”.
3. **Disconnect** removes that grant even in a running voice room. It cannot
   recall a request already sent. Fleet checks again before returning a result.
   Revoke the provider credential separately to disable it at its source.
   Session connectors have independent permissions and commands.

Fleet stores a grant per verified issuer, subject and plugin in PostgreSQL.
`GET /api/plugins` returns aliases, actions, targets, connection state and an
opaque binding. The dashboard sends only `{"binding":"…"}` to
`POST /api/plugins/{name}/link` or `/unlink`. A stale binding returns 409.
Changing credentials, endpoint, actions, targets or pins requires fresh consent.
Disconnect before removing configuration so restoring the old settings cannot
reactivate a saved grant. Reload Control after editing settings.

### Authentication boundary

The first release uses private, operator-provisioned backend credentials.
The owner enables access inside Fleet. No Fleet login token goes to a plugin.
This is a small HTTP adapter protocol. It does not implement MCP or a
provider OAuth consent screen.

For a future shared login, Payne0 supports browser authorization code with
S256 PKCE. Its current issuer has device flow disabled and does not issue
refresh tokens for this client. Keep the identity provider separate from
each backend's OAuth authorization. Prefer a browser redirect per hosted
provider, with its own scopes, callback validation and revocation. Reserve
[device authorization](https://www.rfc-editor.org/rfc/rfc8628.html) for
clients without a usable browser, once the issuer supports it. A future
[MCP adapter](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)
must also use credentials intended for that resource.

## Private settings

Configure the existing Cloudflare Access owner, team, audience and database
first. Set `FLEET_PLUGIN_OWNER_SUB` to the owner's exact subject from a
verified Access assertion. With plugins configured, the single shared Fleet
room and dashboard require that subject in addition to the owner email.
Use separate high-entropy, read-only bearer tokens for independent managers.

Set `FLEET_PLUGINS_FILE` in Control to the absolute path of a private JSON
file with mode `0600`, readable by the Control user. Keep it outside source
control and client settings. If using a container, mount it read-only at
that path. The configured adapter must be reachable from the Control process.
An unset path leaves plugins disabled.

For Compose, include a private override alongside the base configuration.
Keep this override and the JSON file outside the checkout. Set the two
substitution variables in the operator's private environment. The file
must be readable by the container's non-root Control user. A mount does
not change the file's ownership. On Docker Desktop use a Linux filesystem
that preserves private modes.

```yaml
services:
  control:
    environment:
      FLEET_PLUGIN_OWNER_SUB: ${FLEET_PLUGIN_OWNER_SUB:?Set owner subject}
      FLEET_PLUGINS_FILE: /run/fleet/plugins.json
    volumes:
      - type: bind
        source: ${FLEET_PLUGIN_PATH:?Set absolute path}
        target: /run/fleet/plugins.json
        read_only: true
        bind:
          create_host_path: false
```

The browser's text-only preview does not call adapters. Use the authenticated
voice room for commands. Automated tests substitute local identities and
loopback providers, and stub media room creation.

The following uses the opaque fixture IDs and generations from the local
example. Replace both token placeholders with the corresponding generated
tokens before using the file.

```json
{
  "plugins": [
    {
      "name": "work",
      "baseUrl": "http://127.0.0.1:3218",
      "token": "<agent-fixture-token>",
      "actions": [
        {
          "name": "status",
          "targets": [
            { "alias": "atlas", "id": "fixture-agent-atlas", "generation": "fixture-atlas-v1" }
          ]
        }
      ]
    },
    {
      "name": "builds",
      "baseUrl": "http://127.0.0.1:3218",
      "token": "<build-fixture-token>",
      "actions": [
        {
          "name": "health",
          "targets": [
            { "alias": "release", "id": "fixture-build-release", "generation": "fixture-release-v1" }
          ]
        }
      ]
    }
  ]
}
```

For real adapters, provision the opaque target ID and generation through a
trusted operator channel. Update the pin explicitly if the underlying
resource is replaced. Issue narrowly scoped bearer credentials and keep
them out of logs, shell history, screenshots, and Android configuration.

## Adapter protocol

Fleet sends a single `GET {baseUrl}/v1/queries/{action}?target={id}` with
`Authorization: Bearer <token>`, using the URL-encoded opaque target ID.
Use HTTPS with normal certificate validation. Plain HTTP is limited to
literal loopback IPs. Protect the request at the adapter with an exact
action and target grant.

Return HTTP `200` and `application/json` with the following fields, using
the exact action, target ID, and actual generation for the state returned.

```json
{ "action": "status", "target": "fixture-agent-atlas", "generation": "fixture-atlas-v1", "state": "running" }
```

Valid states are `idle`, `running`, `waiting`, `completed`, `failed`,
`cancelled`, `healthy`, `degraded`, and `offline`. Fleet checks the
returned fields against the configured target. Missing or mismatched
identity, generation, and invalid state make the query unavailable. Return
`401` or `403` for denied requests and `404` for unavailable targets.
Supply only the fixed state and identity fields. Logs, titles, histories,
and provider-written messages are outside the contract.

## Offline example

The [Node HTTP fixture](../examples/voice-plugin/server.cjs) simulates a
running agent session and a healthy build. It uses the Node standard library.
Run its loopback checks from the repository root.

```sh
node --test examples/voice-plugin/server.test.cjs
```

For a manual computer demo, supply separate disposable bearer tokens in
`VOICE_PLUGIN_AGENT_TOKEN` and `VOICE_PLUGIN_BUILD_TOKEN` and run
`node examples/voice-plugin/server.cjs`. It listens on
`127.0.0.1:3218`. Use the same tokens in the private Fleet settings above.
Stop the fixture with Ctrl+C. A container's loopback address belongs to
that container, so use a Control process on the same host for this
literal-loopback example.

The fixture exercises the HTTP contract with simulated results. A real
provider and end-to-end phone validation are outside this example.
