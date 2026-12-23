# Offline local session check

Run `node infra/check-connect-session/clients.cjs` from the repository root with Git, Node 22, and the Claude Code and Codex CLIs installed. The check creates a disposable repository and private home for each provider. A loopback-only scripted endpoint supplies fixed responses; placeholder credentials are used and no paid provider requests are made. Each turn runs in a separate connector process, persists its exact provider session ID, and verifies that the resumed request includes the original prompt. Both clients retain their read-only tool restrictions. On Windows, a CLI child may temporarily keep a fixture directory open; the script reports this if cleanup cannot finish.

This check exercises the local session adapter and its persisted ID. It does not exercise hosted authentication, real provider credentials, voice, or remote revocation.

Run `node infra/check-connect-session/edits.cjs` for a scripted structured edit and a correction after a connector-process restart. It uses real installed CLIs and a disposable tracked Git file, never real model requests; grant checks are simulated locally.
