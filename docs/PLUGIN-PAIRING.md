# Plugin pairing

This document tracks the planned pairing implementation. No end-to-end pairing behavior is verified yet.

An agent starts a temporary pairing request. The signed-in Fleet owner enters its code, reviews the agent's self-reported name and session, and explicitly grants read-only access or the elevated follow-up permission. The owner can revoke access. Agent-supplied identity is not independently verified.

## Acceptance checklist

- [ ] Agent can start a short-lived, single-use request over protected ingress without exposing its proof to the owner.
- [ ] Owner authentication is required for preview, approval, listing and revocation; expired or invalid codes fail safely.
- [ ] Phone and desktop account UI shows untrusted identity before an explicit grant; read-only is the default and follow-up is separately chosen.
- [ ] Revocation prevents subsequent access, and errors, retries and unavailable sessions are clear.
- [ ] Automated tests cover authorization, expiry, code reuse, scope, revocation and UI behavior with synthetic data.
- [ ] Document deployment and verify an end-to-end pairing on an actual phone and agent before calling it operational.

Evidence and commit references will be added as milestones are completed. No real credentials, provider calls, or hardware validation are implied by local tests.
