#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $# -eq 1 && $1 = /* ]] || { echo 'Usage: bash infra/kokoro/prepare.sh /absolute/model-directory' >&2; exit 2; }
dest=$1
[[ ! -e $dest && ! -L $dest ]] || { echo 'Model destination must be a new directory' >&2; exit 1; }
mkdir -m 0755 -- "$dest"
work=$(mktemp -d "$dest/.kokoro-download.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
base='https://huggingface.co/hexgrad/Kokoro-82M/resolve/30618d04b530efb8e3ac3bace784f9d4a8dcaa01'
curl --fail --location --proto '=https' --proto-redir '=https' --output "$work/config.json" "$base/config.json"
curl --fail --location --proto '=https' --proto-redir '=https' --output "$work/kokoro-v1_0.pth" "$base/kokoro-v1_0.pth"
curl --fail --location --proto '=https' --proto-redir '=https' --output "$work/af_heart.pt" "$base/voices/af_heart.pt"
(
  cd "$work"
  printf '%s\n' \
    '5abb01e2403b072bf03d04fde160443e209d7a0dad49a423be15196b9b43c17f  config.json' \
    '496dba118d1a58f5f3db2efc88dbdc216e0483fc89fe6e47ee1f2c53f18ad1e4  kokoro-v1_0.pth' \
    '0ab5709b8ffab19bfd849cd11d98f75b60af7733253ad0d67b12382a102cb4ff  af_heart.pt' | sha256sum -c -
)
for file in config.json kokoro-v1_0.pth af_heart.pt; do
  [[ ! -e "$dest/$file" && ! -L "$dest/$file" ]] || { echo 'Model destination already exists' >&2; exit 1; }
done
for file in config.json kokoro-v1_0.pth af_heart.pt; do chmod 0644 "$work/$file"; mv -n -- "$work/$file" "$dest/$file"; done
echo 'Verified Kokoro Heart models installed.'
