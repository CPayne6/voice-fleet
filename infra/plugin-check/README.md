# Native plugin local integration rehearsal

This opt-in local check drives the real plugin setup page through review and
confirmation. The first connection discovers and confirms the owner origin
from a disposable hosted TLS device endpoint; reconnect uses manual entry.
The managed and explicit self-host flows follow the handoff from setup. A
configured existing chat opens only the owner grant. The fixture
rejects any second browser launch. A previously approved connection reuses
its original grant. It uses PGlite, a synthetic signed identity and a copied
plugin installation.

For a disposable HTTPS development server, configured plugin and Chrome
check of a direct grant, run `node --test infra/dev-signin/direct-browser.test.cjs`
after building the control app. This requires Chrome, Playwright and OpenSSL.

For the manual Chrome navigation check, run the following in PowerShell. It drives
the loopback plugin form, intercepts the synthetic owner page, and checks
that the same tab receives approval without sending setup data or a referrer.

```powershell
$env:FLEET_SETUP_BROWSER_CHECK='1'
node --test packages/fleet-connect/plugin-setup.test.cjs
```

Two typed instructions each pass through installed Codex and Claude Code
CLIs configured with scripted loopback-only responses. The check verifies
continuation with the same provider ID and prior context after restart, rejects
a replayed instruction without another provider call, leaves a decoy binding
untouched, and blocks further instructions after revocation. It uses no existing
agent conversation, paid provider, phone, or real account credentials. The check
also uses two simulated cooperative chat identities through the real MCP server
and hosted API to verify targeted receipt, explicitly shared answer, duplicate
rejection, and revoked-target denial. Hosted voice transcript routing targets
the exact chat alias and reads its shared status. These are not real host
conversations.

Prerequisites: Node 22, pnpm with repository dependencies installed, Git,
installed Codex and Claude Code CLIs on PATH, and OpenSSL. Windows and Linux
are supported; the observed end-to-end run was on Windows. From the checkout
root:

```powershell
pnpm exec tsc -b apps/control
node infra/plugin-check/run.cjs
```

On Windows, if OpenSSL is not at `C:\Program Files\Git\usr\bin\openssl.exe`,
set `FLEET_FIXTURE_OPENSSL` to the local executable. On Linux it defaults to
`openssl` on PATH. The check creates a temporary self-signed certificate,
explicitly trusts it in its child process, creates temporary homes and a
disposable Git workspace, and deletes its temporary directory after exit.
Each CLI uses a synthetic key and a scripted local endpoint, with proxies
rejecting other network traffic. Neither uses the user's provider home or
account. A failed check exits nonzero.

This tests new Fleet-managed Codex and Claude Code sessions, not attachment to
the user's active desktop sessions, live providers, marketplace installation,
real Cloudflare Access, mobile hardware, or production deployment. The file
copy tests standalone module resolution with generated SDK vendor content; it
is not an end-to-end marketplace packaging test.
