#!/usr/bin/env bash
# Fails unless the rendered production failover monitor keeps writes and failback on.
set -euo pipefail

if [[ $# -ne 1 ]]; then
  printf 'failover monitor flags: usage: check-failover-monitor-flags.sh <rendered-manifest>\n' >&2
  exit 1
fi
manifest="$1"

for flag in WRITES_ENABLED FAILBACK_ENABLED; do
  status=0
  awk -v flag="$flag" '
    { line = $0; sub(/^[ \t]*(- )?/, "", line) }
    line == ("name: " flag) { want = 1; next }
    want && line == "value: \"true\"" { found = 1 }
    { want = 0 }
    END { exit found ? 0 : 1 }
  ' "$manifest" || status=$?
  case "$status" in
    0) ;;
    1)
      printf '%s must be "true" in the rendered production failover monitor\n' "$flag" >&2
      exit 1
      ;;
    *)
      printf 'failover monitor flags: could not verify %s in %s (awk exit %s)\n' "$flag" "$manifest" "$status" >&2
      exit 1
      ;;
  esac
done
printf 'failover monitor writes and failback are enabled\n'
