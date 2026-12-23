#!/bin/sh
set -eu
test -z "${PGPASSWORD:-}"
test -f original.txt
cat >> result.txt
case "$0" in
  */claude) echo '{"type":"system","subtype":"init","session_id":"00000000-0000-4000-8000-000000000001"}'; echo '{"type":"result","subtype":"success","result":"fixture"}' ;;
  */codex)
    echo '{"type":"thread.started","thread_id":"00000000-0000-4000-8000-000000000001"}'
    echo '{"type":"item.completed","item":{"type":"agent_message","text":"fixture"}}'
    echo '{"type":"turn.completed"}' ;;
  *) exit 2 ;;
esac
