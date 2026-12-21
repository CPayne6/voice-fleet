#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
revision=$(cat REVISION)
[[ $revision =~ ^[0-9a-f]{40}$ ]] || { echo 'Missing release revision' >&2; exit 1; }
if [[ ! -e .env && ! -L .env ]]; then
  node - "$revision" <<'NODE'
const fs=require('node:fs'), crypto=require('node:crypto');
const key=()=>crypto.randomBytes(32).toString('hex');
fs.writeFileSync('.env',[
  'FLEET_IMAGE=voice-fleet-local','FLEET_TAG='+process.argv[2],
  'POSTGRES_PASSWORD='+key(), 'CF_ACCESS_TEAM=', 'CF_ACCESS_AUD=', 'CF_ACCESS_OWNER=',
  'COMPOSE_PROFILES=', 'TUNNEL_TOKEN=', 'FLEET_LAN_IP=', 'LIVEKIT_URL=',
  'LIVEKIT_API_KEY='+key().slice(0,24), 'LIVEKIT_API_SECRET='+key(),
  'WHISPER_MODEL_DIR='+process.cwd()+'/models',''
].join('\n'),{mode:0o600,flag:'wx'});
NODE
  echo 'Created a private .env. Fill in the blank settings using docs/SETUP.md, then run this script again.'
  exit 0
fi
if [[ ${1:-} == --download-model ]]; then
  mkdir -p models
  model=models/ggml-base.en.bin
  if [[ ! -e $model && ! -L $model ]]; then
    download=$(mktemp models/download.XXXXXXXX)
    trap 'rm -f -- "$download"' EXIT
    curl --fail --location --proto '=https' --proto-redir '=https' --output "$download" https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin
    echo "a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002  $download" | sha256sum -c -
    mv -n -- "$download" "$model"
  fi
elif [[ $# -ne 0 ]]; then
  echo 'Usage: bash infra/host/install.sh [--download-model]' >&2
  exit 1
fi
node infra/host/preflight.cjs
image=$(node -p "require('node:util').parseEnv(require('node:fs').readFileSync('.env','utf8')).FLEET_IMAGE")
tag=$(node -p "require('node:util').parseEnv(require('node:fs').readFileSync('.env','utf8')).FLEET_TAG || 'main'")
# Preflight reads .env without shell overrides. Use the same tunnel selection at startup.
profiles=$(node -p "require('node:util').parseEnv(require('node:fs').readFileSync('.env','utf8')).COMPOSE_PROFILES || ''")
tunnel_token=$(node -p "require('node:util').parseEnv(require('node:fs').readFileSync('.env','utf8')).TUNNEL_TOKEN || ''")
export FLEET_IMAGE="$image" FLEET_TAG="$tag" COMPOSE_PROFILES="$profiles" TUNNEL_TOKEN="$tunnel_token"
compose=(docker compose --env-file .env -f compose.yaml -f compose.voice.yaml -f compose.runner.yaml)
if [[ $image == voice-fleet-local ]]; then
  [[ $tag == "$revision" ]] || { echo 'Set the local FLEET_TAG to the revision in REVISION.' >&2; exit 1; }
  docker build -t "$image:$tag" -f infra/host/Dockerfile runner
fi
"${compose[@]}" up -d --wait --wait-timeout 150
curl --fail --silent --show-error http://127.0.0.1:3210/health
"${compose[@]}" exec -T control node - < infra/host/voice-ready.cjs
echo
echo 'Core services started. Follow docs/RUNNER.md for the separate Linux worker.'
