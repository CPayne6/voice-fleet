# Isolated Codex app-server probe

Run `node infra/plugin-codex-check/probe.cjs` with Codex on PATH. It creates a disposable Codex home, starts an app-server over stdio, creates two local threads, verifies both are loaded, and confirms steering with a fabricated turn ID is rejected. It makes no provider turn and does not address a real user session. It uses no account or provider credential.

This is a discovery and rejection test, not proof that Fleet can attach to a user's existing conversation or attribute a response to a specific instruction. It does not test a live turn, concurrent replies, queue delivery, remote clients, or permissions. `codex queue --help` describes enqueueing and optional resume; successful queueing does not establish processing or response attribution. Existing-thread support remains disabled until these guarantees and user consent can be proven.
