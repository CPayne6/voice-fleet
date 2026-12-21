# Internal provider gateway

This optional gateway accepts only POST requests for `/v1/responses`, `/v1/messages`, and `/v1/messages/count_tokens`. It forwards them to fixed HTTPS provider hosts, streams responses, rejects redirects, and does not log requests or credentials. It has no published host ports. It mounts configured secret files read-only and reads them for each request. Configured files must be readable by the container's `node` user. Never place keys in the image or source tree.

On the runner's rootless Docker daemon, create the dedicated network once. Reuse the same name when generating runner settings.

```sh
export FLEET_WORKER_NETWORK=fleet-private
docker network create --internal "$FLEET_WORKER_NETWORK"
```

Set either or both of `OPENAI_KEY_FILE` (Codex) and `ANTHROPIC_KEY_FILE` (Claude) to absolute paths to protected, single-line key files, then run `docker compose -f infra/gateway/compose.yaml up -d --build --wait`. Unset the unused variable. An empty bundled file disables that provider. Startup and periodic checks verify file readability and format without calling providers. Recreate the gateway after replacing a mounted key file. The gateway also joins a separate outbound network for HTTPS. Limit membership of the worker network to trusted disposable workers: any member can use the gateway credentials, and the gateway has no per-worker authentication, quotas, billing limits, or request content filtering. An internal Docker network prevents direct external connectivity for workers; it does not make untrusted workloads safe.

From a worker on that network the fixed base URL is `http://fleet-gateway:8080/v1` for both providers; supported routes are `/v1/responses`, `/v1/messages` (also exactly `?beta=true`) and `/v1/messages/count_tokens`. The runner passes provider-specific base URLs and placeholder CLI credentials. Other API endpoints and provider headers are unsupported, so CLI compatibility is unverified and calls may fail. No production credentials or actual provider calls were used to validate this implementation.

## File permissions with rootless Docker

Put the host key files in a private directory outside the repository, owned by the rootless daemon user and mode 700. Start with mode 600 on each file. Compose file-backed secrets use bind mounts and preserve host permissions. In rootless Docker, files owned by the daemon user appear owned by container root. The gateway runs as the unprivileged `node` user, so it cannot read a mode-600 file owned only by the daemon user. [Docker UID/GID mapping](https://docs.docker.com/engine/security/rootless/uid-gid-mapping/) · [Compose service secrets](https://docs.docker.com/reference/compose-file/services/#secrets)

On the same daemon, build the image and identify the gateway container UID with `docker compose -f infra/gateway/compose.yaml run --rm --no-deps --entrypoint id gateway -u`. Determine its mapped host UID from the daemon's actual subordinate UID mapping. For the standard single-range rootless mapping, container UID 1000 maps to the start of the daemon user's subordinate UID range plus 999. On a filesystem with POSIX ACL support, grant only that mapped UID read access to each enabled file with `setfacl -m "u:${gateway_host_uid}:r--" -- "$OPENAI_KEY_FILE"`, substituting the confirmed UID and repeating for Anthropic if enabled. Check the effective file ACL with `getfacl`. Keep the containing directory private and preserve the ACL when rotating files.

Verify the mounted files without printing them or sending provider requests.

```sh
docker compose -f infra/gateway/compose.yaml run --rm --no-deps gateway node server.js --check-keys
```

The **Packaged gateway rehearsal** runs on GitHub-hosted Ubuntu with disposable values. It checks the gateway image and Compose deployment on internal networks. Run the key-readability check on the actual rootless daemon to validate its UID mapping and file permissions.

Run offline checks with `node --test infra/gateway/server.test.js`. They use a loopback fake upstream and fixture keys.
