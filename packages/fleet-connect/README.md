# Local Fleet Connect (prototype)

This client depends on a hosted device service that is not yet available. Do not use it for production until its authentication, consent, provider sandbox, recovery and revocation integration have been reviewed end to end.

Build an installable archive from this checkout with `npm pack` in this directory. After the archive has been published by a trusted operator, the intended command is:

```
npx --yes <trusted-archive-url> connect <device-https-origin> <owner-https-origin> codex <absolute-workspace> <spoken-alias>
```

Additional `provider workspace alias` triples request a fixed group under one owner approval. The client opens the owner verification link on this computer; use `--no-browser` to print it for manual use. Proofs remain local, protected by Windows CurrentUser DPAPI or private POSIX file permissions. `fleet-connect revoke` revokes locally; also revoke the grant in Fleet.

Add `--share-answers` only if you consent to bounded provider responses being sent as progress summaries. Common sensitive markers are suppressed, but automatic filtering cannot guarantee removal of every secret. The prototype offers read-only provider tool permissions. Claude currently has tools disabled, so it cannot inspect the workspace. Claim recovery depends on the hosted service returning the same active binding on a repeated claim. Server-initiated cancellation is detected on the next poll, rather than instantly. Do not publish its archive or describe it as a working hosted integration.
