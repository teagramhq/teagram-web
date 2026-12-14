# Teagram Web on k3s

The production overlay uses the `teagram` namespace shared with teagram-server.
Its image digest is supplied by the `teagram-web-image-pin` artifact from the
`Private MTProto Artifact Publication` workflow. Render the overlay with
`python3 deploy/k8s/render.py --pin <pin.json> --source-commit <sha>` before
applying it; the committed all-zero digest is only a render-time placeholder
and must never be applied.

The publisher emits `teagram-web-image-pin-<source-commit>-<image-digest>` with
`image`, `sourceCommit`, and `artifactDigest` fields. The recorded image digest
is the registry manifest digest; `artifactDigest` ties it to the reviewed web
bundle.

The `ci` overlay changes only the image reference. `test: k8s-deploy` builds the
audited private artifact with the existing Dockerfile, imports that image into a
throwaway k3s cluster, and applies the same Deployment and Service resources.
The stage 3 production workflow can use the same image pin artifact to render
the prod overlay before its server-side dry-run.

The CI cluster uses the pinned k3s `v1.37.1+k3s1` image with Traefik,
ServiceLB, and metrics-server disabled, matching production.

The service listens on port 80 and forwards to the container's unprivileged
Nginx port 8080. `/healthz` is used for Kubernetes probes; the CI smoke check
also fetches `/` and the JavaScript app bundle.

## Production deployment

`Deploy.` follows successful image publications from `master`. It selects the
matching `teagram-web-image-pin-<source-commit>-<image-digest>` artifact,
refreshes that selection after taking the serialized deployment slot, and
checks its source commit and private-artifact digest before rendering the
production overlay. Only the published source commit is checked out.

The k3s job keeps its existing identity checks, server-side dry run, rollout,
and rollback. With `WEB_ORIGIN` unset or set to `k3s`, it verifies the public
route and logs `rollout=verified sha=<source-commit>`. With `WEB_ORIGIN=pages`,
it keeps the fallback current, checks it through its own local route, and logs
`fallback=verified sha=<source-commit>`.

The Pages job uses the same selected image pin. It verifies the Pages
configuration and deployment branch policy, publishes the pinned image's web
root with the required static routes, and confirms the selected source commit
and referenced app assets are served byte for byte from the selected artifact.
It checks all four pinned GitHub Pages IPs and, when Pages is selected as the
public origin, the public Pages hostname. It logs
`pages=verified sha=<source-commit>` in `k3s` mode or
`rollout=verified sha=<source-commit>` in `pages` mode, so each successful run
contains exactly one `rollout=verified` line.

The `test: k8s-deploy` job runs the same deployment script in a throwaway k3s
cluster. It first deploys and smokes the reviewed image, then substitutes an
unavailable image and requires the script to restore the prior ReplicaSet and
image. The test cluster uses the production k3s image and disable flags.

## Pages failover monitor

The separate `failover` overlay runs the monitor in the `web-failover`
namespace with its own service account. Render it with the same image pin and
`--overlay failover`. The `Deploy.` identity remains unable to read Secrets in
this namespace; the namespace, service account, Role, and RoleBinding are
provisioned through the cutover bootstrap.

The monitor reads `RECORD_NAME` and `MONITOR_NAMESPACE` from its environment.
They default to `web.teagram.io` and `web-failover`; the production overlay
leaves both unset. The probe uses the configured record name for SNI and the
HTTP Host header, and the Cloudflare record check requires that exact name.

Before starting the monitor, provision a `web-failover-config` Secret in that
namespace with keys `zone-id`, `record-id`, `pages-target`, `tunnel-target`,
`pages-ip`, and `initial-target`. These values stay outside the repository. The
`web-failover-token` Secret can contain a `token` key for Cloudflare API access.
The token is mounted at `/run/credentials/cloudflare/token` and never enters an
environment variable. Without the token, the monitor still runs in dry-run mode
and logs its decisions, but cannot validate the DNS record. Enabling writes
without the token fails closed. Its Role grants `get` for only that named
Secret, `get` and `patch` for only its state ConfigMap, permission to create
ConfigMaps in the isolated namespace, and permission to create warning Events.
The monitor creates its runtime state ConfigMap on first use. It is excluded
from the applied overlay so a redeploy preserves the recorded target and hourly
change history.

Live failover is on: the `failover` overlay sets `WRITES_ENABLED="true"` and
`FAILBACK_ENABLED="true"` (both since 2026-12-08, after the isolated drill
passed). The monitor reads and validates the configured DNS record at startup
and before every write. To turn writes or failback off again, set that variable
to `"false"` in `deploy/k8s/failover/deployment.yaml`. In the same change, update
that flag's entry in the `expected` array in `.github/scripts/check-failover-monitor-flags.sh` to `"false"`.
In `check_failover_monitor_flags_behavior` in `.github/scripts/test-deploy-workflow-contract.sh`,
make the both-flags fixture match the new expected values, and make the matching
`writes-off` or `failback-off` negative fixture hold the value the guard now rejects.
Otherwise `check: k8s-manifests`
and the deploy workflow contract stay red. Then render and apply the overlay and
confirm the rollout completes.
Those steps are the whole change for one flag. Stopping the monitor is a full
shutdown, not a flag change. It needs the same guard and fixture updates, for
both flags at once: set both variables to `"false"` in
`deploy/k8s/failover/deployment.yaml`, set both entries in the `expected` array
in `.github/scripts/check-failover-monitor-flags.sh` to `"false"`, make the both-flags fixture
in `check_failover_monitor_flags_behavior` match, and make each negative fixture
hold the value the guard now rejects. Without those changes the guard rejects the
rendered overlay, and `check: k8s-manifests` and the deploy workflow contract stay
red. Then render and apply the overlay, wait for the rollout, and scale the
monitor to zero with
`kubectl scale deployment web-failover-monitor -n web-failover --replicas=0`.
Use that only to stop the monitor. The two variables can be switched
independently, and failback can be switched on only after the Pages certificate
has been verified. The probe dials the secret-configured Pages IP
directly and uses the configured record name for SNI and HTTP Host. Go's built-in verifier
checks one DNS name. `InsecureSkipVerify` disables that built-in check; the TLS
callback replaces it with full X.509 validation against the image's system
roots, validity period, and server-auth usage. It checks the configured record
name first, then the exact configured `pages-target` value; either name must pass all those
checks. This hostname fallback allows GitHub Pages' `*.github.io` certificate,
but it does not relax chain, expiry, or server-auth checks and accepts no third
name. The trust boundary is the configured Pages IP and hostname pair plus the
image's root CA bundle. A compromised configuration Secret or trusted CA is
outside the monitor's protection. This probe checks the Pages origin, not
Cloudflare's edge certificate. After TLS, it still requires HTTP 200 and a
valid `mtproto-target.json` deployment identity.
Logs use structured `level=alert` entries and Kubernetes Warning Events for a
denied write or exhausted change cap; the metrics Service exposes probe status,
current origin, change count, the safety lock, and whether writes and failback
were enabled at startup (`web_failover_writes_enabled` and
`web_failover_failback_enabled`) on port 9090.

## Isolated failover drill

The `failover-test` overlay runs a second monitor in `web-failover-test`, with
its own service account, Role, state ConfigMap, and namespaced Secrets. It enables
record writes and failback. Its configured record name is
`failover-test.teagram.io`; the monitor rejects that name if it is configured
as `web.teagram.io`, and refuses startup if the configured record ID resolves
to the production record. It identifies the test instance from the pod's
namespace metadata, refuses a mismatched `MONITOR_NAMESPACE`, and refuses to
start if record or state validation fails. The production overlay remains
unchanged.

The test monitor keeps `failover-test.teagram.io` as the Cloudflare DNS record
name, but sends `web.teagram.io` as the HTTPS SNI and Host when it probes the
Pages IP. This is the custom domain configured for the GitHub Pages site; the
throwaway test name is used only for DNS. The production probe continues to
use its configured record name. If the Pages custom domain changes, update the
test probe hostname alongside `productionRecordName`.

Before applying the overlay, create the Cloudflare Tunnel public-hostname route
for `failover-test.teagram.io` to
`http://teagram-web.teagram.svc.cluster.local:80`. Cloudflare creates a
proxied CNAME for the route; creating a DNS record first prevents saving the
route because that hostname already exists. In the Cloudflare DNS dashboard,
edit the generated CNAME in place so its content is the same Pages target as
production, and keep it proxied. Use that generated record's ID as
`TEST_RECORD_ID`. This leaves the route configured while the monitor starts
with the record on Pages. See [Cloudflare Tunnel troubleshooting](https://developers.cloudflare.com/cloudflare-one/troubleshooting/tunnel/#i-see-an-a-aaaa-or-cname-record-with-that-host-already-exists).

Keep the Pages and tunnel targets, generated Cloudflare record ID, and Pages IP
in a test-only config Secret in `web-failover-test`. The Cloudflare token is a
separate Secret mounted only in that namespace. Set `initial-target` to the
Pages target. The test record and route must be available before starting the
monitor.

Create a new Cloudflare API token for this drill only, with Zone DNS Edit
permission scoped to the `teagram.io` zone. Never reuse the production token.
Save the drill token value in `./cloudflare-token` for the command below.

Create the test namespace and its Secrets, then render and start only the test
overlay. Use an audited pin and its source commit as for the other overlays:

```sh
kubectl create namespace web-failover-test
kubectl create secret generic web-failover-config -n web-failover-test \
  --from-literal=zone-id="$ZONE_ID" \
  --from-literal=record-id="$TEST_RECORD_ID" \
  --from-literal=pages-target="$PAGES_TARGET" \
  --from-literal=tunnel-target="$TUNNEL_TARGET" \
  --from-literal=pages-ip="$PAGES_IP" \
  --from-literal=initial-target="$PAGES_TARGET"
kubectl create secret generic web-failover-token -n web-failover-test \
  --from-file=token=./cloudflare-token
python3 deploy/k8s/render.py --pin "$PIN" --source-commit "$SOURCE_SHA" \
  --overlay failover-test > ./web-failover-test.yaml
kubectl apply --filename ./web-failover-test.yaml
kubectl rollout status deployment/web-failover-monitor -n web-failover-test --timeout=120s
kubectl logs deployment/web-failover-monitor -n web-failover-test --tail=50
```

To force a Pages probe failure, change only the test Secret to a reserved,
non-routable documentation address, then restart the test monitor so it reads
the new environment value:

```sh
kubectl patch secret web-failover-config -n web-failover-test --type=merge \
  -p '{"stringData":{"pages-ip":"192.0.2.1"}}'
kubectl rollout restart deployment/web-failover-monitor -n web-failover-test
kubectl rollout status deployment/web-failover-monitor -n web-failover-test --timeout=120s
```

The monitor probes every 20 seconds and should log `event=dns_record_switched`
with the tunnel target within about one minute. Check the Cloudflare record's
content in the dashboard or API; a proxied record's public DNS answer is the
Cloudflare edge, not its configured target.

While it points to the tunnel, request `/`, `/turnstile`, and an unknown path on
`https://failover-test.teagram.io`. `/` and `/turnstile` should return HTTP 200,
and the unknown path (`/no-such-route-<source commit>`, the same probe the deploy smoke uses) should return HTTP 404 with the app shell, as
GitHub Pages does. Every response should carry the baseline headers from
`deploy/teagram-web/security-headers.conf`: `Content-Security-Policy`,
`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`,
`X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`; `/turnstile` also
carries `Cross-Origin-Opener-Policy: same-origin`.

```sh
commit=<source-commit-sha>
for path in / /turnstile "/no-such-route-$commit"; do
  curl -sS -D - -o /dev/null "https://failover-test.teagram.io$path"
done
```

Restore the known-good Pages IPv4 in the test Secret and restart the test
monitor again:

```sh
kubectl patch secret web-failover-config -n web-failover-test --type=merge \
  -p "{\"stringData\":{\"pages-ip\":\"$PAGES_IP\"}}"
kubectl rollout restart deployment/web-failover-monitor -n web-failover-test
kubectl rollout status deployment/web-failover-monitor -n web-failover-test --timeout=120s
```

After about ten healthy minutes, confirm the Cloudflare record content returns
to the Pages target.

Once the record is back on Pages, remove the test monitor and its Secret data,
the test Tunnel route, and the test Cloudflare record:

```sh
kubectl delete namespace web-failover-test
```

Revoke the drill-only API token in the Cloudflare dashboard, then remove its
local copy:

```sh
rm ./cloudflare-token
```

The monitor logs and `/metrics` Service are available in the test namespace
throughout the drill. The CI render and throwaway k3s checks validate both
overlays and verify that each monitor's Role is confined to its own namespace.

If startup reports `pending_state_unsubmitted`, the ConfigMap contains a
transition intent without a persisted PATCH confirmation. After a pod restart,
the monitor keeps writes locked even if the live target matches `from` or `to`,
because it cannot distinguish an interrupted request from an operator edit.
For manual recovery, first disable writes and failback, wait for that rollout,
then scale `web-failover-monitor` to zero. Inspect both the configured Cloudflare
record and the saved journal:

```sh
kubectl scale deployment web-failover-monitor -n web-failover --replicas=0
kubectl get configmap web-failover-state -n web-failover \
  -o jsonpath='{.data.state\.json}' > ./web-failover-state-backup.json
kubectl edit configmap web-failover-state -n web-failover
```

The JSON file backs up only the runtime state. To undo a bad manual edit while
the monitor remains scaled to zero, run `kubectl edit configmap web-failover-state -n web-failover`
again and restore only `data.state.json` from the backup file.
Do not reapply a saved ConfigMap object: its old `metadata.resourceVersion` can
conflict with the current object version.

Edit `data.state.json` only after verifying the record ID, name, type, proxy
setting, and live target. If the record is at `pending.to` and Cloudflare's
change history confirms that transition, set `target` to `pending.to`, add
`pending.at` to `changes` once, preserve every other change from the last hour,
and remove `pending`. If the record is at `pending.from` and the change history
confirms that no transition occurred, preserve `target` and `changes` and remove
`pending`. If the target differs, the ConfigMap data is missing, or the recent
change history cannot be reconstructed, leave writes disabled and restore a
verified state backup or reconstruct the complete hourly ledger before
restarting. After editing, scale the monitor back to one replica while writes
remain disabled:

```sh
kubectl scale deployment web-failover-monitor -n web-failover --replicas=1
```

Confirm the pod is ready and no state-loss or
`pending_state_unsubmitted` alert appears. Then enable writes through the normal
deployment configuration and verify `web_failover_safety_locked` is `0`; if it
is `1`, disable writes and keep investigating.

For a monitor rollback, first set `WRITES_ENABLED=false` and
`FAILBACK_ENABLED=false`, wait for the rollout, then scale
`web-failover-monitor` to zero in `web-failover`. The web deployment and tunnel
route remain available, and the monitor state and Secrets stay in place for
recovery. The production cluster has no preview environment; CI validates the
rendered manifests and RBAC in a throwaway k3s cluster and exercises the
decision logic with a forced failing probe and a simulated ten-minute recovery.
