# Temporary local Fleet sign-in

This is a development-only service for the person at this PC. It uses an in-memory database, loopback-only HTTPS and one explicit local approval. It does **not** verify a real account or replace Cloudflare Access. Do not expose it to a network or use it as production authentication. Local processes under the same user are inside its trust boundary.

Build the control app and install workspace dependencies first. With Node 22, OpenSSL and Chrome available, run:

```sh
node infra/dev-signin/start.cjs
```

On Windows the launcher uses Git for Windows OpenSSL and the standard Chrome path; `FLEET_DEV_OPENSSL` and `FLEET_DEV_CHROME` can select different executables. It prints a temporary catalog path. Copy that generated catalog into the existing local Fleet catalog only after backing it up, then refresh the plugin in the relevant client. A running conversation or MCP process must be deliberately reloaded or restarted to use the updated copy. The generated catalog uses a new prerelease version on each run to avoid stale cached certificate paths.

The generated plugin sets `FLEET_DEVICE_ORIGIN` and `NODE_EXTRA_CA_CERTS` only in its own MCP process. Configured chats open the approval page directly in a temporary Chrome profile pinned to the development certificate. Manual and managed setup can start with the loopback setup form and continue in the same tab. The server uses the pending code to preview the provider and chat name. Opening the page starts no session. Verify the names, choose the access level and click **Grant access**. The local session is created only after that approval succeeds. The normal published plugin and its service configuration are not modified.

An operator can instead supply `FLEET_DEVICE_ORIGIN` to the plugin process, or include a trusted `fleet-service.json` with only `{"deviceOrigin":"https://your-device-origin"}` in a distribution. The pinned file takes precedence over the environment. Never put credentials in either value. The dev catalog deliberately omits that file so the temporary endpoint is selected.

## Refresh an active development session

For servers started before direct approval was available, start a new server and relink. Old servers have no direct preview endpoint.

To update the plugin while retaining the running server and its data, pass the **original temporary catalog** printed at startup. Run this as the user who launched the server, with the same temporary directory.

```sh
node infra/dev-signin/refresh.cjs "/absolute/path/to/fleet-local-dev-XXXXXX/catalog"
```

The command creates a sibling catalog with a new version using the current tracked plugin source, the original loopback address and the public development certificate. It never reads the private key. Back up your installed local catalog, copy the new catalog's `packages/fleet-connect` contents into the existing catalog's matching directory, and run `codex plugin add fleet-connect@fleet` or `claude plugin update fleet-connect@fleet`. Reload the client and start linking again. An already-open setup page retains the old behavior. If the server stopped or its certificate expired, start a new development service instead.

Stop with Ctrl+C, close the dedicated browser, and restore the backed-up catalog and refresh the plugin. The temporary server data and sign-in end with the process; any dev grant or pending instruction must not be treated as a production connection. No real provider, voice service or phone is started by this launcher.
