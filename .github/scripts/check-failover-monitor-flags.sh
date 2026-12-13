#!/usr/bin/env bash
# Fails unless the rendered production failover monitor keeps writes and failback on.
set -euo pipefail

if [[ $# -ne 1 ]]; then
  printf 'failover monitor flags: usage: check-failover-monitor-flags.sh <rendered-manifest>\n' >&2
  exit 1
fi
manifest="$1"

# The value each flag must hold in the rendered production failover monitor.
declare -A expected=([WRITES_ENABLED]=true [FAILBACK_ENABLED]=true)

for flag in WRITES_ENABLED FAILBACK_ENABLED; do
  expected_value="${expected[$flag]}"
  status=0
  awk -v flag="$flag" -v value="$expected_value" '
    { line = $0; sub(/^[ \t]*(- )?/, "", line) }
    line == ("name: " flag) { want = 1; next }
    want && line == ("value: \"" value "\"") { found = 1 }
    { want = 0 }
    END { exit found ? 0 : 1 }
  ' "$manifest" || status=$?
  case "$status" in
    0) ;;
    1)
      printf '%s must be "%s" in the rendered production failover monitor\n' "$flag" "$expected_value" >&2
      exit 1
      ;;
    *)
      printf 'failover monitor flags: could not verify %s in %s (awk exit %s)\n' "$flag" "$manifest" "$status" >&2
      exit 1
      ;;
  esac
done
printf 'failover monitor flags match their expected values\n'
