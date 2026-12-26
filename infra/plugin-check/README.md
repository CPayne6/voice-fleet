# Native plugin local integration rehearsal

This opt-in local check drives the real local plugin setup page through its
review and confirm steps, then uses a disposable hosted owner/device server,
PGlite database, synthetic signed identity, and a copied plugin installation.
It sends two typed instructions each through installed Codex and Claude Code CLIs configured to
use a scripted loopback-only responses server. It verifies the second request
resumes the same provider ID and sees prior context after the connector restarts,
a separate decoy binding receives no operations, and revocation blocks further
instructions. No existing agent conversation, paid provider, phone, or real
account credentials are used. The setup and hosted servers bind loopback only.

Prerequisites: Node 22, pnpm with repository dependencies installed, Git,
installed Codex and Claude Code CLIs on PATH, and OpenSSL. Windows and Linux
are supported; the observed end-to-end run was on Windows. From the
checkout root:

```powershell
pnpm exec tsc -b apps/control
node infra/plugin-check/run.cjs
```

On Windows, if OpenSSL is not at `C:\Program Files\Git\usr\bin\openssl.exe`,
set `FLEET_FIXTURE_OPENSSL` to the local executable. On Linux it defaults to
`openssl` on PATH. The check
creates its own temporary self-signed certificate, explicitly trusts only that
certificate in its child process, creates temporary homes and a disposable Git
workspace, and deletes its own temporary directory after exit. Each CLI uses a temporary home, a synthetic key and a local scripted endpoint
with proxies rejecting other network traffic; neither uses the user's provider
home or account. It needs no
provider service or installation. A failed check exits nonzero.

This tests new Fleet-managed Codex and Claude Code sessions, not attachment to the user's active
Codex or Claude desktop session, a live provider, marketplace installation,
real Cloudflare Access, mobile hardware, or production deployment. The file
copy tests standalone module resolution with generated SDK vendor content; it
is not an end-to-end marketplace packaging test.
