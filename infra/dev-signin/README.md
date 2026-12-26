# Temporary local Fleet sign-in

This is a development-only service for the person at this PC. It uses an in-memory database, loopback-only HTTPS and an explicit local browser click followed by a separate grant. It does **not** verify a real account or replace Cloudflare Access. Do not expose it to a network or use it as production authentication. Local processes under the same user are inside its trust boundary.

Build the control app and install workspace dependencies first. With Node 22, OpenSSL and Chrome available, run:

```sh
node infra/dev-signin/start.cjs
```

On Windows the launcher uses Git for Windows OpenSSL and the standard Chrome path; `FLEET_DEV_OPENSSL` and `FLEET_DEV_CHROME` can select different executables. It prints a temporary catalog path. Copy that generated catalog into the existing local Fleet catalog only after backing it up, then refresh the plugin in the relevant client. A running conversation or MCP process must be deliberately reloaded or restarted to use the updated copy. The generated catalog uses a new prerelease version on each run to avoid stale cached certificate paths.

The generated plugin sets `FLEET_DEVICE_ORIGIN` and `NODE_EXTRA_CA_CERTS` only in its own MCP process. Its owner-link helper opens a separate temporary Chrome profile pinned to the ephemeral certificate's public key; no machine trust settings or general certificate bypass are changed. On the owner page select **Continue on this PC**, review the self-reported chat, and separately choose and grant access. The normal published plugin and its service configuration are not modified.

An operator can instead supply `FLEET_DEVICE_ORIGIN` to the plugin process, or include a trusted `fleet-service.json` with only `{"deviceOrigin":"https://your-device-origin"}` in a distribution. The pinned file takes precedence over the environment. Never put credentials in either value. The dev catalog deliberately omits that file so the temporary endpoint is selected.

Stop with Ctrl+C, close the dedicated browser, and restore the backed-up catalog and refresh the plugin. The temporary server data and sign-in end with the process; any dev grant or pending instruction must not be treated as a production connection. No real provider, voice service or phone is started by this launcher.
