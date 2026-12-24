#!/usr/bin/env bash
# Registry installs with the packaged host service only.
set -euo pipefail
cd "$(dirname "$0")/../.."
exec 9>.deploy.lock
flock -n 9 || exit 0
unit=voice-fleet-runner.service
[[ -L active-runner ]] || { echo "Missing packaged active-runner link" >&2; exit 1; }
systemctl is-active --quiet "$unit" || { echo "Host runner must be active" >&2; exit 1; }
systemctl show "$unit" -p ExecStart --value | grep -q '/active-runner/dist/worker-main.js' || exit 1
compose=(node infra/host/compose.cjs)
image=$(node -p "require('node:util').parseEnv(require('node:fs').readFileSync('.env','utf8')).FLEET_IMAGE")
tag=$(node -p "require('node:util').parseEnv(require('node:fs').readFileSync('.env','utf8')).FLEET_TAG || 'main'")
[[ $image =~ ^ghcr.io/[a-z0-9_.-]+/[a-z0-9_.-]+$ && $tag =~ ^(main|[a-f0-9]{40})$ ]] || exit 1
docker pull --quiet "$image:$tag" >/dev/null
id=$(docker image inspect --format '{{.Id}}' "$image:$tag")
[[ $id =~ ^sha256:[a-f0-9]{64}$ ]] || exit 1
old=$(readlink active-runner)
running=$("${compose[@]}" ps -q control)
[[ -n $running ]] || exit 1
previous=$(docker inspect --format '{{.Image}}' "$running")
[[ $previous =~ ^sha256:[a-f0-9]{64}$ ]] || exit 1
target="runner-${id#sha256:}"
if [[ $old == "$target" && $previous == "$id" ]]; then exit 0; fi
node infra/host/preflight.cjs
busy=$("${compose[@]}" exec -T db psql -U postgres -d fleet_prod -Atc "SELECT count(*) FROM operations.jobs WHERE status IN ('running','verifying','publishing')")
if [[ $busy != 0 ]]; then echo 'Update deferred until active tasks finish'; exit 0; fi
if [[ ! -d $target ]]; then
  stage=$(mktemp -d .runner-stage.XXXXXXXX)
  container=$(docker create "$id")
  trap 'docker rm "$container" >/dev/null || true' EXIT
  docker cp "$container:/app/." "$stage/"
  docker rm "$container" >/dev/null
  trap - EXIT
  test -s "$stage/dist/worker-main.js"
  test -s "$stage/node_modules/@fleet/runner/dist/process.js"
  chmod 755 "$stage"
  mv -T "$stage" "$target"
fi
speech=$(node -p "require('node:util').parseEnv(require('node:fs').readFileSync('.env','utf8')).FLEET_KOKORO_ENABLED || '0'")
services=(control whisper)
options=()
if [[ $speech == 1 ]]; then services+=(kokoro); options+=(--no-build); fi
activate() {
  local ref=$1 link=$2
  docker tag "$ref" "voice-fleet-release:${ref#sha256:}" || return 1
  "${compose[@]}" --release-image-id "$ref" up -d --force-recreate --no-deps --pull never --wait --wait-timeout 150 "${options[@]}" "${services[@]}" || return 1
  curl -fsS http://127.0.0.1:3210/health >/dev/null || return 1
  "${compose[@]}" exec -T control node - < infra/host/voice-ready.cjs || return 1
  ln -s "$link" ".next-runner-$$" || return 1
  mv -Tf ".next-runner-$$" active-runner || return 1
  systemctl start "$unit" || return 1
  sleep 3
  systemctl is-active --quiet "$unit"
}
systemctl stop "$unit"
if ! activate "$id" "$target"; then
  echo 'Activation failed. Restoring previous runtime. Database migrations are not reverted.' >&2
  systemctl stop "$unit" || true
  activate "$previous" "$old" || echo 'Recovery failed. Check service logs.' >&2
  exit 1
fi
echo "Activated API and runner $id"
