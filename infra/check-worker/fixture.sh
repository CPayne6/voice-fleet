#!/bin/sh
set -eu
test -z "${PGPASSWORD:-}"
test -f original.txt
cat >> result.txt
case "$0" in
  */claude) echo '{"type":"result","subtype":"success","result":"fixture"}' ;;
  */codex)
    echo '{"type":"item.completed","item":{"type":"agent_message","text":"fixture"}}'
    echo '{"type":"turn.completed"}' ;;
  *) exit 2 ;;
esac
