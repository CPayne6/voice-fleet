# Hosted local acceptance fixture

On Linux with Node 22, pnpm, `npm`, `tar`, and OpenSSL available, install dependencies and build the repository, then run:

```sh
pnpm install --frozen-lockfile
pnpm build
node infra/hosted-check/run.cjs
```

The opt-in fixture packs the actual local-connect client into a temporary directory and uses temporary local TLS keys, a synthetic signed Access application token, and a disposable PGlite database. It runs the real hosted HTTP endpoints on loopback with two isolated owners, and launches simulated Claude and Codex executables. It checks consent, discovery, voice transcripts, targeted follow-up, fixed events, answer sharing enabled and disabled, agent restart, and revocation. It stops child processes and deletes its generated temporary files.

The test makes no live provider calls and does not start LiveKit, use a microphone or validate phone hardware, real Cloudflare ingress, or a production PostgreSQL deployment. It is not a substitute for the separate packaged PostgreSQL and deployment readiness checks. It is not run by CI automatically.
