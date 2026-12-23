# Two-project local edit acceptance

On Linux with Node 22, pnpm, npm, Git, tar and OpenSSL available, install dependencies, build the repository and run:

```sh
pnpm install --frozen-lockfile
pnpm build
node infra/hosted-edit-check/run.cjs
```

This opt-in fixture packs the actual local connector into a temporary directory and starts real hosted HTTP routes on loopback with temporary TLS keys, a synthetic signed owner and a disposable PGlite database. It creates two independent disposable Git repositories and launches scripted Claude and Codex stand-ins. It requests local edit opt-in for each named workspace, approves the group, sends targeted voice and typed instructions, verifies Git diff and JavaScript syntax results, restarts the connector and corrects one project without modifying the other. It checks ambiguous voice input, duplicate aliases, a read-only grant, fresh proof-bound grant checks and the absence of source or paths in returned status. Generated state and keys are removed on exit.

The test does not contact a real provider, execute project code, start LiveKit, capture audio or use phone hardware. PGlite and loopback TLS are fixtures; this does not validate a deployed PostgreSQL server, Cloudflare ingress, real provider behavior or physical devices. It is not a new CI gate.
