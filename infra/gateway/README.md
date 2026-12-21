# Internal provider gateway

This optional gateway accepts only POST requests for `/v1/responses`, `/v1/messages`, and `/v1/messages/count_tokens`. It forwards them to fixed HTTPS provider hosts, streams responses, rejects redirects, and does not log requests or credentials. It has no published host ports. It mounts configured secret files read-only and reads them for each request. Configured files must be readable by the container's `node` user. Never place keys in the image or source tree.

On the runner's rootless Docker daemon, create the dedicated network once. Reuse the same name when generating runner settings.

```sh
export FLEET_WORKER_NETWORK=fleet-private
docker network create --internal "$FLEET_WORKER_NETWORK"
```

Set either or both of `OPENAI_KEY_FILE` (Codex) and `ANTHROPIC_KEY_FILE` (Claude) to absolute paths to protected, single-line key files, then run `docker compose -f infra/gateway/compose.yaml up -d --build --wait`. Unset the unused variable. An empty bundled file disables that provider. Startup and periodic checks verify file readability and format without calling providers. Recreate the gateway after replacing a mounted key file. The gateway also joins a separate outbound network for HTTPS. Limit membership of the worker network to trusted disposable workers: any member can use the gateway credentials, and the gateway has no per-worker authentication, quotas, billing limits, or request content filtering. An internal Docker network prevents direct external connectivity for workers; it does not make untrusted workloads safe.

From a worker on that network the fixed base URL is `http://fleet-gateway:8080/v1` for both providers; supported routes are `/v1/responses`, `/v1/messages` (also exactly `?beta=true`) and `/v1/messages/count_tokens`. The runner passes provider-specific base URLs and placeholder CLI credentials. Other API endpoints and provider headers are unsupported, so CLI compatibility is unverified and calls may fail. No production credentials or actual provider calls were used to validate this implementation.

Run offline checks with `node --test infra/gateway/server.test.js`. They use a loopback fake upstream and fixture keys.
