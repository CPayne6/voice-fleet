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

## Local voice manager with typed input

From a checkout with dependencies installed, use Node 22 or later and run:

```sh
pnpm exec tsc -b apps/control apps/client
node infra/dev-signin/start.cjs --manager
```

The launcher serves the shared React manager controls only in this mode. No microphone, LiveKit, phone, Cloudflare, public tunnel or account credentials are needed for this local service. Both listeners bind to 127.0.0.1. A linked coding client may still use its real provider and workspace permissions. Choose a disposable workspace.

1. Load the printed temporary catalog in your coding client, preferably in an isolated profile. The launcher never edits your installed profile. In a fresh chat, ask Fleet Connect to link **this chat**.
2. Expand **Connection settings** and give the chat a recognizable name. Select **Share bounded provider answers with Fleet** only if you want the answer text returned. The default reports that the agent replied without exposing its answer. Confirm the review, verify the agent, choose **Read and send instructions** and click **Grant access**. Repeat only for additional chats you want to connect.
3. Click **Open voice manager** in the approval tab. Refresh once the plugin has claimed the grant. Pick the primary chat and optionally the specific peers it may instruct. Click **Save voice manager**. The sender always targets the saved manager, even when you have unsaved edits.
4. In the primary chat ask “Use Fleet Connect to listen for 15 minutes. Reply to each phone request and continue listening until the window ends or I stop it.” The host must actually call `wait_for_phone`, `reply_to_phone` and `wait_for_phone({continueListening:true})` between turns. Delegates must separately be listening.
5. In the manager tab send “Fleet, reply with the word ready” and then “Fleet, repeat your last answer”. This exercises the manual voice command parser and hosted manager broker with private HTTP replies. It accepts free-form manager instructions only. Built-in controls like “check status” are excluded.

Only a successful approval creates a 15-minute local cookie. Keep the same isolated Chrome profile. The conversation keeps up to 50 turns in page memory. Opening **Manager settings** and returning preserves the thread. Reload the page, disable the manager or save a different grant to clear it. A timeout after 90 seconds, a closed tab or a changed grant can leave work already delivered. Check the chat before retrying. The server blocks overlapping turns and repeated request IDs for its lifetime, with a limit of 1,000 submissions per run. Disable the manager to withdraw its delegation grant. Stop the server to discard the entire temporary installation.

Run `node --test infra/dev-signin/manager.test.cjs` after compilation for a browser-free rehearsal with the generated setup page, temporary HTTPS certificate, fake polling agent, two private answers and one withheld answer. It checks cross-origin rejection, stale selections, duplicates and manager removal. No actual model or headset is used.

For an isolated Chrome check, run `node --test infra/dev-signin/direct-browser.test.cjs`. The manager case exercises the generated plugin and a scripted host, verifies the single-tab handoff, then sends two requests at phone and desktop widths. The temporary profile and local grants are discarded afterward.
