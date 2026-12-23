# Pairing browser acceptance

Run the complete local reference flow on Linux with Node 22, pnpm, Playwright Chromium and its standard system libraries installed:

```sh
pnpm test:pairing-e2e
```

If Chromium has not been installed for the current user, run `node apps/control/node_modules/playwright-core/cli.js install chromium` after `pnpm install --frozen-lockfile`. The command builds the checkout, creates disposable PGlite and private temporary agent homes, and exercises phone-sized and desktop browser windows. A loopback-only proxy simulates owner and service identities; pairing, approval, instruction, broker, revocation, and the reference provider are real local code. It verifies the actual reply and saved note for the same session and generation, then verifies an authenticated same-origin instruction receives HTTP 409 after revocation. It uses no LiveKit, real credentials, microphone, or model calls.

For an actual self-hosted setup, configure the owner and separate agent service ingress as described in [Plugin pairing](PLUGIN-PAIRING.md). On the agent host initialize and enroll the reference agent with its private configuration. On the phone or desktop, sign in to the owner account, open **Account**, enter the temporary code under **Paired agents**, review the agent-provided identity, and explicitly choose **Read and send follow-up instructions** before granting access. After the agent claims the grant and starts polling, choose **Message agent**, enter a one-line instruction, and select **Send instruction**. The **Agent reply** is returned for that exact session. Use **Revoke** to disable later instructions. Read-only grants cannot send instructions.

This browser check uses simulated sign-in and viewport sizes, not a real identity provider or physical phone. It does not establish production ingress, real provider, microphone, or headset behavior. The reference notes provider is a demonstration, not a production authorization boundary.
