#!/usr/bin/env bash
set -euo pipefail
[[ $(uname -sm) == 'Linux x86_64' ]] || { echo 'Build on Linux x86_64' >&2; exit 1; }
root=$(pwd)
node --test infra/host/operator-ready.test.cjs infra/host/preflight.test.cjs infra/host/hosted-ready.test.cjs infra/host/inventory.test.cjs infra/host/readiness.test.cjs infra/host/runner.test.cjs infra/host/update.test.cjs infra/host/voice-ready.test.cjs infra/host/recover-patch.test.cjs
release=$(mktemp -d)
trap 'rm -rf -- "$release"' EXIT
pnpm --filter @fleet/control deploy --legacy --prod "$release/runner"
test -f "$release/runner/dist/worker-main.js"
test -f "$release/runner/dist/hosted-main.js"
test -f "$release/runner/node_modules/@fleet/runner/dist/process.js"
# Legacy deploy can link the workspace root back to the build machine.
link="$release/runner/node_modules/.pnpm/node_modules/@fleet/control"
if [[ -L "$link" ]]; then ln -sfn ../../../.. "$link"; fi
if [[ -n $(find "$release/runner" -xtype l -print -quit) ]]; then
  echo 'Broken runtime link in release' >&2
  exit 1
fi
cp -r apps/client/dist "$release/runner/public"
cp apps/client/LICENSE "$release/runner/public/vite-license.txt"
cp compose.yaml compose.voice.yaml compose.runner.yaml compose.kokoro.yaml "$release/"
mkdir -p "$release/infra"
cp -r docs "$release/"
for dir in host runner worker gateway kokoro; do
  mkdir "$release/infra/$dir"
done
cp infra/host/{compose.cjs,preflight.cjs,inventory.cjs,readiness.cjs,operator-ready.cjs,smoke.cjs,voice-ready.cjs,hosted-ready.cjs,hosted.env.example,voice-fleet-hosted.service,runner.cjs,repo-access.cjs,recover-patch.cjs,backup.sh,Dockerfile,install.sh,update.sh} "$release/infra/host/"
cp infra/runner/{runner.env.example,voice-fleet-runner.service} "$release/infra/runner/"
cp infra/worker/{Dockerfile,Dockerfile.browser,browser.cjs} "$release/infra/worker/"
cp infra/gateway/{Dockerfile,README.md,server.js,server.test.js,compose.yaml,disabled.key} "$release/infra/gateway/"
cp infra/kokoro/{Dockerfile,server.py,smoke.py,benchmark.py,prepare.sh,README.md,voice-fleet-kokoro.service} "$release/infra/kokoro/"
ln -s runner "$release/active-runner"
sed -i 's|apps/control/dist/worker-main.js|active-runner/dist/worker-main.js|' "$release/infra/runner/voice-fleet-runner.service"
revision=${GITHUB_SHA:-$(git rev-parse HEAD)}
[[ $revision =~ ^[0-9a-f]{40}$ ]] || exit 1
printf '%s\n' "$revision" > "$release/REVISION"
if [[ -n ${GITHUB_REPOSITORY:-} ]]; then
  printf 'FLEET_IMAGE=ghcr.io/%s\nFLEET_TAG=%s\n' "${GITHUB_REPOSITORY,,}" "$revision" > "$release/image.env.example"
fi
cd "$release"
node infra/host/smoke.cjs
tar --exclude='./runner/src' --exclude='./runner/tsconfig.*' -czf "$root/fleet-linux-amd64.tar.gz" .
cd "$root"
sha256sum fleet-linux-amd64.tar.gz > fleet-linux-amd64.tar.gz.sha256

