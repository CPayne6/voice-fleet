# Local USB session simulation

From the Fleet source checkout, install dependencies with
`pnpm install --frozen-lockfile` and run `pnpm demo:usb`. Open
[the local fixture](http://127.0.0.1:3215/fixture) and type one of these
sample commands.

```text
list sessions on cloud
check session atlas on lab
tell session atlas on lab to review the fixture
tell session atlas on cloud to inspect the layout
```

The lab session is pinned and read-only. The cloud session accepts fixture
instructions. The page links to delivery counts so you can confirm the target.
Stop with Ctrl+C to discard the in-memory data. Use `pnpm demo:usb --port 3216`
for a second local instance. The launcher and phone use the default port 3215.

Control and both simulated providers bind only to IPv4 loopback. The demo uses
PGlite and the same transcript parser and guarded HTTP adapter as
`pnpm demo:sessions`. It ignores Fleet, PostgreSQL, Cloudflare and LiveKit
environment settings. Providers record fixture messages in memory and run no
jobs or external operations. The demo uses no camera, microphone or LiveKit.

## Client contract

Use the numeric address `http://127.0.0.1:3215`. The USB client can reach it
through the Android development bridge's reverse mapping for TCP 3215.
Clients without a browser Origin can call the API directly. Browser requests
must use the exact same origin.

| Request | Success |
| --- | --- |
| `GET /api/local-fixture/info` | `200` with `{"mode":"simulation","protocol":"fleet-usb-fixture-v1"}` |
| `POST /api/local-fixture/transcript` with `Content-Type: application/json` and `{"text":"check session atlas on cloud"}` | `200` with `{"reply":"Session atlas on cloud is running."}` |
| `GET /api/local-fixture/deliveries` | `200` with in-memory `cloud` and `lab` delivery counts |

Check the simulation marker before sending a command. The normal Control health
endpoint is shared with other local previews. A refused simulated instruction
returns a reply on the transcript path, and an invalid HTTP request returns a
non-success status. Keep this exercise on the local development machine.
