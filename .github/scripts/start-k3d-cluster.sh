#!/usr/bin/env bash
set -euo pipefail

: "${K3D_CLUSTER:?K3D_CLUSTER must be set}"
: "${K3S_IMAGE:?K3S_IMAGE must be set}"

"$(go env GOPATH)/bin/k3d" cluster create "$K3D_CLUSTER" \
  --servers 1 \
  --agents 0 \
  --wait \
  --image "$K3S_IMAGE" \
  --k3s-arg '--disable=traefik,servicelb,metrics-server@server:*' \
  --k3s-arg '--system-default-registry=mirror.gcr.io@server:*'
kubectl config use-context "k3d-$K3D_CLUSTER"
kubectl wait --for=condition=Ready node --all --timeout=120s

node_container="k3d-${K3D_CLUSTER}-server-0"
containerd_config=/var/lib/rancher/k3s/agent/etc/containerd/config.toml
pause_image="$(docker exec "$node_container" sed -nE \
  's/^[[:space:]]*(sandbox_image|sandbox)[[:space:]]*=[[:space:]]*"([^"]+)".*/\2/p' \
  "$containerd_config")"
[[ "$pause_image" == mirror.gcr.io/* ]] || {
  printf 'k3s pause image must be sourced from mirror.gcr.io; found %s\n' "$pause_image" >&2
  exit 1
}

kubectl rollout status deployment/coredns --namespace kube-system --timeout=120s
coredns_image="$(kubectl get deployment/coredns --namespace kube-system \
  --output jsonpath='{.spec.template.spec.containers[?(@.name=="coredns")].image}')"
[[ "$coredns_image" == mirror.gcr.io/* ]] || {
  printf 'k3s CoreDNS image must be sourced from mirror.gcr.io; found %s\n' "$coredns_image" >&2
  exit 1
}
printf 'k3s system images: pause=%s coredns=%s\n' "$pause_image" "$coredns_image"
