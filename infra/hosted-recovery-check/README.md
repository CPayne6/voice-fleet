# Hosted recovery acceptance

On Linux with Node 22, pnpm, npm, Git, tar and OpenSSL, run from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm build
node infra/hosted-recovery-check/run.cjs
```

This opt-in fixture packs the actual connector, creates disposable repositories and hosted loopback TLS endpoints with PGlite, and uses scripted local providers. It checks a completion while the owner is disconnected, delivery after reconnection without a second successful send, failed digest publication followed by retry after recreating voice-service objects on the same database, duplicate request rejection after a lost response, and an interrupted connector killed after a file write but before its checks. After connector restart, the uncertain outcome is visible, follow-ups are disabled, and no second provider call or write occurs. Wrong-owner requests and revoked pending events are rejected. It deletes temporary state and is not a CI gate.

The voice-service recreation models a server component restart against the same database, not an operating-system or database process restart. A successful transport publish is not proof that a device received or played the message; delivery across an unacknowledged network failure can be uncertain. No real provider, LiveKit, microphone, audio playback or phone is used.

If a local session reports an unknown outcome, inspect the selected workspace and Git diff before taking action. Revoke the old connection, then reconnect with `--replace` after reviewing the result; do not blindly resend the original instruction. For missed updates, reconnect and request the digest. Check the exact session and owner before retrying; revoke access if it is no longer wanted. See [workspace edit recovery](../../packages/fleet-connect/WORKSPACE-EDITS.md) and [hosted setup](../../docs/HOSTED.md).
