#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf 'origin verifier result: %s\n' "$1" >&2
  exit 1
}

if [[ $# -ne 2 ]]; then
  fail 'usage: check-pages-origin-result.sh <k3s|pages> <commit-sha>'
fi

origin="$1"
source_commit="$2"
if [[ ! "$source_commit" =~ ^[0-9a-f]{40}$ ]]; then
  fail 'source commit must be a full 40-character SHA'
fi

case "$origin" in
  k3s) expected_result="pages=verified sha=$source_commit" ;;
  pages) expected_result="rollout=verified sha=$source_commit" ;;
  *) fail 'origin must be k3s or pages' ;;
esac

verifier_output="$(cat)"
routes_line_count=0
result_line_count=0
expected_result_line_count=0
while IFS= read -r line; do
  case "$line" in
    pages_origin_routes=verified*)
      if [[ ! "$line" =~ ^pages_origin_routes=verified\ count=[1-9][0-9]*\ ips=.+$ ]]; then
        fail 'route result line is malformed'
      fi
      routes_line_count=$((routes_line_count + 1))
      ;;
    pages=verified\ sha=*|rollout=verified\ sha=*)
      result_line_count=$((result_line_count + 1))
      if [[ "$line" == "$expected_result" ]]; then
        expected_result_line_count=$((expected_result_line_count + 1))
      fi
      ;;
  esac
done <<<"$verifier_output"

if [[ "$routes_line_count" != 1 || "$result_line_count" != 1 || "$expected_result_line_count" != 1 ]]; then
  fail 'expected exactly one route result and one matching origin and commit result'
fi

printf '%s\n' "$verifier_output"
