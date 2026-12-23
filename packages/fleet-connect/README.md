# Local Fleet Connect (prototype)

This client depends on a hosted device service that is not yet available. Do not use it for production until its authentication, consent, provider sandbox, recovery and revocation integration have been reviewed end to end.

Build an installable archive from this checkout with `npm pack` in this directory. The main-branch **Test and publish** workflow also retains a `fleet-connect-prototype` artifact with the archive and SHA-256 checksum; it does not publish an npm package. The artifact is for operator testing and does not provision hosted services. After an operator distributes a verified archive, the intended command is:

```
npx --yes <trusted-archive-url> connect <device-https-origin> <owner-https-origin> codex <absolute-workspace> <spoken-alias>
```

Additional `provider workspace alias` triples request a fixed group under one owner approval. The client opens the owner verification link on this computer; use `--no-browser` to print it for manual use. Proofs remain local, protected by Windows CurrentUser DPAPI or private POSIX file permissions. `fleet-connect revoke` revokes locally; also revoke the grant in Fleet.

Add `--share-answers` only if you consent to bounded provider responses being sent as progress summaries. Common sensitive markers are suppressed, but automatic filtering cannot guarantee removal of every secret. The prototype offers read-only provider tool permissions. Claude currently has tools disabled, so it cannot inspect the workspace. Claim recovery depends on the hosted service returning the same active binding on a repeated claim. Server-initiated cancellation is detected on the next poll, rather than instantly. This is not yet a working hosted integration.

A repeat `connect` resumes only when both HTTPS origins, the complete provider/workspace/alias group, and answer-sharing consent match the stored connection. To change any of these, first revoke the old grant in Fleet and run `fleet-connect revoke`, then repeat `connect` with the new details and `--replace`. The prior protected state is retained privately as a retired file; remove it only when no longer needed. An expired pending request first attempts proof-bound recovery of an already claimed grant; if it was never claimed, use `--replace`.

If a local process stops during a provider turn, the outcome is unknown. The client does not rerun that turn or accept another follow-up on that interrupted binding. Check the provider and Fleet task history, revoke the old grant, and reconnect. Expired progress events and late result receipts are discarded; an authorization denial on the next poll revokes only the affected binding.
