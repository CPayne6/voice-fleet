# Plugin pairing

This document tracks the planned pairing implementation. No end-to-end pairing behavior is verified yet. The store/controller lifecycle and mocked owner UI have local fixture coverage.

An agent starts a temporary pairing request. The signed-in Fleet owner enters its code, reviews the agent's self-reported name and session, and explicitly grants read-only access or the elevated follow-up permission. The owner can revoke access. Agent-supplied identity is not independently verified.

## Acceptance checklist

- [ ] Agent can start a short-lived, single-use request over protected ingress without exposing its proof to the owner.
- [ ] Owner authentication is required for preview, approval, listing and revocation; expired or invalid codes fail safely.
- [x] Phone and desktop account UI shows untrusted identity before an explicit grant; read-only is the default and follow-up is separately chosen. Mock browser check and build passed (5fad4fc).
- [ ] Revocation prevents subsequent access, and errors, retries and unavailable sessions are clear.
- [ ] Automated tests cover authorization, expiry, code reuse, scope, revocation and UI behavior with synthetic data.
- [ ] Document deployment and verify an end-to-end pairing on an actual phone and agent before calling it operational.

The store/controller fixture tests cover lifecycle, expiry and rate limits, separate guards, and active-list visibility (5ecdb41). Integrated route and real-device verification remain pending. No real credentials, provider calls, or hardware validation are implied by local tests.

## Operator setup (implementation in progress)

Configure the Fleet owner Access application and PostgreSQL first. Pairing is opt-in: add `FLEET_PLUGIN_OWNER_SUB`, `CF_ACCESS_AGENT_AUD`, and `CF_ACCESS_AGENT_CLIENT_ID` to the existing private server `.env` without replacing its secrets. `FLEET_PLUGIN_OWNER_SUB` is the verified owner's Access subject; `CF_ACCESS_AGENT_AUD` is a separate service-application audience, distinct from the owner's `CF_ACCESS_AUD`; and `CF_ACCESS_AGENT_CLIENT_ID` identifies the allowed service token. The service verifier also uses `CF_ACCESS_TEAM`. Recreate the control service to apply settings. Leave both agent values unset to disable pairing. Partial or conflicting settings fail startup.

Set up separate Access-protected ingress for the agent service identity and the owner-facing app. The service identity must only reach the agent pairing and paired transport operations; owner review and grant endpoints require the owner's existing session. Do not expose control directly or reuse the owner audience for service access. This is a single server setup, not a new Access application per agent. Keep the service token secret and agent proof in private files; never include them in an image, repository, shell history or logs. Revoking one pairing does not revoke the shared service credential.

The reference agent is under `examples/paired-agent`; its invocation and integration must be verified before use. The Android standalone app opens the same server UI; sign in, open **Account**, and review the code there. Actual phone navigation, service ingress, credential flow and end-to-end behavior remain unverified.
