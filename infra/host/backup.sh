#!/usr/bin/env bash
set -euo pipefail
umask 077
if [[ $# != 1 || $1 == --help ]]; then
  echo 'Usage: bash infra/host/backup.sh /absolute/path/to/new-backup.dump' >&2
  [[ ${1:-} == --help ]] && exit 0
  exit 2
fi
output=$1
if [[ $output != /* || -e $output || -L $output ]]; then
  echo 'Choose an absolute path that does not already exist.' >&2
  exit 1
fi
dir=$(dirname -- "$output")
[[ -d $dir ]] || { echo 'Backup parent directory does not exist.' >&2; exit 1; }
tmp=$(mktemp "$dir/.fleet-backup.XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
if ! docker compose -f compose.yaml exec -T db pg_dump -U postgres -d fleet_prod -Fc > "$tmp"; then
  echo 'Database backup failed.' >&2; exit 1
fi
if ! docker compose -f compose.yaml exec -T db pg_restore --list < "$tmp" > /dev/null; then
  echo 'Backup validation failed.' >&2; exit 1
fi
# Hard-link creation is atomic and refuses to replace an existing destination.
if ! ln -- "$tmp" "$output"; then
  echo 'Could not create backup destination; check permissions and existing files.' >&2; exit 1
fi
echo 'Backup created and archive listing validated.'
