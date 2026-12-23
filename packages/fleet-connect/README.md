# Local Fleet Connect (prototype)

This client depends on a hosted device service that is not yet available. Do not use it for production until its authentication, consent, provider sandbox, recovery and revocation integration have been reviewed end to end.

Build an installable archive from this checkout with `npm pack` in this directory. After the archive has been published by a trusted operator, the intended command is:

```
npx --yes <trusted-archive-url> connect <device-https-origin> <owner-https-origin> codex <absolute-workspace> <spoken-alias>
```

Additional `provider workspace alias` triples request a fixed group under one owner approval. The client opens the owner verification link on this computer; use `--no-browser` to print it for manual use. Proofs remain local, protected by Windows CurrentUser DPAPI or private POSIX file permissions. `fleet-connect revoke` revokes locally; also revoke the grant in Fleet.

The prototype offers read-only provider tool permissions. Claude currently has tools disabled, so it cannot inspect the workspace. It does not provide a consented answer-sharing flow, and its single-use claim cannot recover if the claim response is lost. It does not yet support reliable stale-lock recovery, server-initiated immediate cancellation, or a terminal QR without an optional separately installed renderer. Do not publish its archive or describe it as a working hosted integration.
