# Reuse across the stack

For every subsystem, including authentication, networking, media, persistence, workers, tests and deployment, check existing workspace code first. Then look for a maintained SDK and a small official example before writing custom infrastructure. Start with the links in [the plan](docs/PLAN.md).

Prefer supported libraries over copied internals. Adapt only the pieces that fit the pinned versions and self-hosting model. Avoid extra services and hosted defaults. Check licenses, preserve notices and record the source URL and version or commit for imported code. Never copy demo credentials or permissive authorization defaults.

Test the integration at its boundaries, including denied access, disconnects and retries where applicable. Keep one React client for browser and Tauri.
