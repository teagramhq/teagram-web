#!/usr/bin/env bash
set -euo pipefail

if (($# < 2)); then
  printf 'usage: %s <pull-base-images.sh> <digest-pinned-mirror-image>...\n' "$0" >&2
  exit 64
fi

pull_base_images=$1
shift
if [[ ! -f $pull_base_images ]]; then
  printf 'base image helper not found: %s\n' "$pull_base_images" >&2
  exit 1
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cat >"$tmp/docker" <<'DOCKER_STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$DOCKER_CALL_LOG"
exit 1
DOCKER_STUB
chmod +x "$tmp/docker"

for image in "$@"; do
  if [[ ! $image =~ ^mirror\.gcr\.io/.+:[^/]+@sha256:[0-9a-f]{64}$ ]]; then
    printf 'fixture image must be a digest-pinned mirror reference: %s\n' "$image" >&2
    exit 1
  fi

  calls="$tmp/docker-calls"
  : >"$calls"
  if PATH="$tmp:$PATH" DOCKER_CALL_LOG="$calls" PULL_RETRY_DELAY_SECONDS=0 \
    bash "$pull_base_images" --image "$image" >"$tmp/pull.log" 2>&1; then
    printf 'base image helper accepted a failed mirror pull: %s\n' "$image" >&2
    exit 1
  fi
  if ! grep --fixed-strings --line-regexp --quiet "pull $image" "$calls"; then
    printf 'base image helper did not pull the expected mirror reference: %s\n' "$image" >&2
    exit 1
  fi
  if grep --fixed-strings --line-regexp --invert-match --quiet "pull $image" "$calls"; then
    printf 'base image helper attempted a non-mirror fallback after failure: %s\n' "$image" >&2
    cat "$calls" >&2
    exit 1
  fi
done

printf 'digest-pinned fixture mirrors fail without a Docker Hub fallback\n'
