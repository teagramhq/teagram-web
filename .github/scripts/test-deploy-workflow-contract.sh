#!/usr/bin/env bash
# Guards web image publication and the production k3s deployment flow.
# GitHub and shell expressions are compared as literal text throughout this contract.
# shellcheck disable=SC2016
set -euo pipefail

workflow="${DEPLOY_WORKFLOW:-.github/workflows/deploy.yml}"
expected_if="\${{ (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/master') || (github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push') }}"
expected_concurrency_group="\${{ ((github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/master') || (github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push')) && 'deploy-teagram-web' || format('deploy-teagram-web-ineligible-{0}-{1}', github.run_id, github.run_attempt) }}"
expected_deploy_if="\${{ needs.check-published-image-pin.outputs.skip == 'false' }}"
expected_run_name="\${{ inputs.issue && format('{0} [{1}]', github.workflow, inputs.issue) || '' }}"
expected_issue_description='Issue key to report this run to (e.g. MAIN-123). Leave empty for no report.'
private_artifact_workflow="${PRIVATE_ARTIFACT_WORKFLOW:-.github/workflows/private-artifact.yml}"
repository_ci_workflow="${REPOSITORY_CI_WORKFLOW:-.github/workflows/ci.yml}"
deployment_stack_workflow="${DEPLOYMENT_STACK_WORKFLOW:-.github/workflows/deployment-stack-checks.yml}"
real_client_browser_flow_workflow="${REAL_CLIENT_BROWSER_FLOW_WORKFLOW:-.github/workflows/real-client-browser-flow.yml}"
identity_scan_root="${DEPLOY_IDENTITY_SCAN_ROOT:-.}"
# Split legacy references so this contract does not scan itself.
legacy_routes=("tag:ci-""deploy" "teagram-k3s-""api")
legacy_deploy_identity=("teagram-" "deployer")

fail() {
  printf '%s: %s\n' "$workflow" "$1" >&2
  exit 1
}

query() {
  yq -r "$1" "$workflow"
}

publication_query() {
  yq -r "$2" "$1"
}

check_publication_call_graph() {
  local ci_group private_group stack_group group cancel_in_progress caller_if build_if workflow_path

  [[ "$(publication_query "$private_artifact_workflow" '.on.pull_request.branches | join(",")')" == master ]] ||
    fail 'private artifact pull request checks must remain scoped to master'
  [[ "$(publication_query "$private_artifact_workflow" '.on.push.branches | join(",")')" == master ]] ||
    fail 'private artifact publication must retain its master push trigger'
  [[ "$(publication_query "$private_artifact_workflow" '.on.workflow_run.workflows | join(",")')" == 'Private MTProto Artifact Request' ]] ||
    fail 'private artifact publication must follow the request workflow'
  [[ "$(publication_query "$private_artifact_workflow" '.on.workflow_run.types | join(",")')" == completed ]] ||
    fail 'private artifact publication must wait for request completion'
  [[ "$(publication_query "$private_artifact_workflow" '.on.workflow_run.branches | join(",")')" == master ]] ||
    fail 'private artifact workflow-run publication must remain scoped to master'

  [[ "$(publication_query "$private_artifact_workflow" '.jobs.check-repository-ci.uses')" == './.github/workflows/ci.yml' ]] ||
    fail 'master publication must call repository CI'
  [[ "$(publication_query "$private_artifact_workflow" '.jobs.check-deployment-stack.uses')" == './.github/workflows/deployment-stack-checks.yml' ]] ||
    fail 'master publication must call deployment stack checks'
  for job in check-repository-ci check-deployment-stack; do
    caller_if="$(publication_query "$private_artifact_workflow" ".jobs.$job.if")"
    [[ "$caller_if" == *"needs.check-publication-request.result == 'success'"* && \
      "$caller_if" == *"needs.check-publication-request.outputs.publish_private_artifact == 'true'"* ]] ||
      fail "$job must run only for an approved publication request"
  done
  [[ "$(publication_query "$private_artifact_workflow" '.jobs.build-private-artifact.needs | sort | join(",")')" == 'check-deployment-stack,check-publication-request,check-repository-ci' ]] ||
    fail 'private artifact build must wait for the request, repository CI, and deployment stack checks'
  build_if="$(publication_query "$private_artifact_workflow" '.jobs.build-private-artifact.if')"
  [[ "$build_if" == *"needs.check-repository-ci.result == 'success'"* && \
    "$build_if" == *"needs.check-deployment-stack.result == 'success'"* ]] ||
    fail 'private artifact build must require both reusable workflows to pass'
  [[ "$(publication_query "$private_artifact_workflow" '.jobs.publish-private-artifact.needs | sort | join(",")')" == 'build-private-artifact,check-publication-request' ]] ||
    fail 'private artifact publication must wait for its verified build'
  [[ "$(publication_query "$private_artifact_workflow" '.jobs.publish-teagram-web-image.needs | sort | join(",")')" == 'build-private-artifact,check-publication-request,publish-private-artifact' ]] ||
    fail 'web image publication must wait for the verified private artifact'

  ci_group="$(publication_query "$repository_ci_workflow" '.concurrency.group')"
  private_group="$(publication_query "$private_artifact_workflow" '.concurrency.group')"
  stack_group="$(publication_query "$deployment_stack_workflow" '.concurrency.group')"
  [[ "$ci_group" == teagram-web-ci-* ]] ||
    fail 'repository CI concurrency group must use literal prefix teagram-web-ci'
  [[ "$private_group" == teagram-web-private-artifact-* ]] ||
    fail 'private artifact concurrency group must use literal prefix teagram-web-private-artifact'
  [[ "$stack_group" == teagram-web-deployment-stack-checks-* ]] ||
    fail 'deployment stack checks concurrency group must use literal prefix teagram-web-deployment-stack-checks'
  [[ "$ci_group" != "$private_group" && "$ci_group" != "$stack_group" && "$private_group" != "$stack_group" ]] ||
    fail 'master publication workflows must have distinct concurrency groups'

  for group in "$ci_group" "$private_group" "$stack_group"; do
    [[ "$group" == *"github.event_name == 'pull_request'"* && "$group" == *'github.event.pull_request.number'* ]] ||
      fail 'pull request concurrency groups must be scoped by pull request number'
    [[ "$group" == *"format('pr-{0}', github.event.pull_request.number)"* ]] ||
      fail 'pull request concurrency groups must include the pull request number'
    [[ "$group" == *'github.run_id'* && "$group" == *'github.run_attempt'* ]] ||
      fail 'non-PR concurrency groups must be unique to each run attempt'
    [[ "$group" == *"format('run-{0}-{1}', github.run_id, github.run_attempt)"* ]] ||
      fail 'non-PR concurrency groups must include the run ID and attempt'
  done
  for workflow_path in "$repository_ci_workflow" "$private_artifact_workflow" "$deployment_stack_workflow"; do
    cancel_in_progress="$(publication_query "$workflow_path" '.concurrency."cancel-in-progress"')"
    [[ "$cancel_in_progress" == *"github.event_name == 'pull_request'"* ]] ||
      fail "$workflow_path must cancel superseded pull request runs only"
  done
  [[ "$(publication_query "$repository_ci_workflow" '.jobs.check-security.steps[] | select(.name == "Check out code") | .with."fetch-depth"')" == 1 ]] ||
    fail 'check: security must check out shallowly; its Gitleaks step fetches the pull request range itself'
  [[ "$(publication_query "$repository_ci_workflow" '[.jobs.check-k8s-manifests.steps[] | select((.run // "") | contains("bash .github/scripts/check-failover-monitor-flags.sh \"$RUNNER_TEMP/web-failover-prod.yaml\"")) ] | length')" == 1 ]] ||
    fail 'check: k8s-manifests must run the failover monitor flag guard on the rendered production failover overlay'
}

publication_call_graph_self_test() (
  set -euo pipefail
  local tmp private_group
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  private_group="$(publication_query "$private_artifact_workflow" '.concurrency.group')"
  TEST_PRIVATE_GROUP="$private_group" yq '.concurrency.group = strenv(TEST_PRIVATE_GROUP)' \
    "$repository_ci_workflow" >"$tmp/ci.yml"
  if DEPLOY_WORKFLOW="$workflow" \
    PRIVATE_ARTIFACT_WORKFLOW="$private_artifact_workflow" \
    REPOSITORY_CI_WORKFLOW="$tmp/ci.yml" \
    DEPLOYMENT_STACK_WORKFLOW="$deployment_stack_workflow" \
    bash "$0" --contract-only >/dev/null 2>&1; then
    fail 'publication call-graph self-test accepted a shared concurrency group'
  fi
)

publisher_pin_prefix() {
  local pin_template
  pin_template="$(publication_query "$private_artifact_workflow" \
    '.jobs.publish-teagram-web-image.steps[] | select(.name == "Publish the immutable web image pin") | .with.name')"
  [[ "$pin_template" =~ ^([A-Za-z0-9-]+)\$\{\{ ]] ||
    fail 'web image pin upload name must start with a literal prefix before its template values'
  printf '%s\n' "${BASH_REMATCH[1]}"
}

check_target_selection() (
  set -euo pipefail
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  query '.jobs.check-published-image-pin.steps[] | select(.id == "target") | .run' >"$tmp/target.sh"
  query '.jobs.deploy-web.steps[] | select(.id == "refresh") | .run' >"$tmp/refresh.sh"
  cat >"$tmp/gh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
api_path=
for arg in "$@"; do
  [[ "$arg" == repos/test/web/* ]] && api_path="$arg"
done

# Like gh on a 5xx: the error body goes to stdout and the exit status is non-zero.
if [[ -n "${TEST_TRANSIENT_PATH:-}" && "$api_path" == *"$TEST_TRANSIENT_PATH"* ]]; then
  failures=$(<"$TEST_TRANSIENT_COUNTER")
  if ((failures > 0)); then
    printf '%s\n' "$((failures - 1))" >"$TEST_TRANSIENT_COUNTER"
    printf '{"message":"Server Error"}\n'
    echo 'gh: Server Error (HTTP 502)' >&2
    exit 1
  fi
fi

if [[ "$api_path" == *'/actions/workflows/private-artifact.yml/runs?'* ]]; then
  printf '%s\n' "$TEST_RUNS"
elif [[ "$api_path" =~ /actions/runs/([0-9]+)/artifacts ]]; then
  run_id="${BASH_REMATCH[1]}"
  if [[ "$run_id" == "${TEST_ARTIFACT_API_FAILURE_RUN_ID:-}" ]]; then
    exit 1
  fi
  if [[ "$run_id" == "${TEST_ARTIFACT_API_MALFORMED_RUN_ID:-}" ]]; then
    printf '{"artifacts":{}}\n'
    exit 0
  fi
  if [[ "$run_id" == "$TEST_UNPUBLISHED_RUN_ID" ]]; then
    printf '{"artifacts":[]}\n'
  elif [[ "$run_id" == "$TEST_EVENT_RUN_ID" && "$TEST_EVENT_PUBLICATION" == true ]]; then
    printf '{"artifacts":[{"name":"%s%s-%s","expired":false}]}\n' "$TEST_PIN_PREFIX" "$RUN_HEAD_SHA" "$TEST_EVENT_DIGEST"
  elif [[ "$run_id" == "$TEST_LATEST_RUN_ID" && "$TEST_LATEST_PUBLICATION" == true ]]; then
    printf '{"artifacts":[{"name":"%s%s-%s","expired":false}]}\n' "$TEST_PIN_PREFIX" "$TEST_LATEST_SHA" "$TEST_LATEST_DIGEST"
  elif [[ "$run_id" == "$TEST_PUBLISHED_RUN_ID" && "$TEST_PUBLISHED_PUBLICATION" == true ]]; then
    printf '{"artifacts":[{"name":"%s%s-%s","expired":false}]}\n' "$TEST_PIN_PREFIX" "$TEST_PUBLISHED_SHA" "$TEST_PUBLISHED_DIGEST"
  else
    printf '{"artifacts":[]}\n'
  fi
elif [[ "$api_path" =~ /actions/runs/([0-9]+)/jobs ]]; then
  run_id="${BASH_REMATCH[1]}"
  [[ "${TEST_JOBS_API_FAILURE:-false}" != true ]] || exit 1
  [[ "$run_id" == "$TEST_EVENT_RUN_ID" ]] || {
    echo "unexpected job query for run $run_id" >&2
    exit 1
  }
  printf '{"jobs":[{"name":"publish: teagram-web-image","conclusion":"%s"}]}\n' \
    "$TEST_EVENT_JOB_CONCLUSION"
elif [[ "$api_path" == *'/compare/'* ]]; then
  [[ "$TEST_COMPARISON" != api-error ]] || exit 1
  printf '%s\n' "$TEST_COMPARISON"
else
  echo "unexpected forge query: $*" >&2
  exit 1
fi
SH
  chmod +x "$tmp/gh"
  printf '#!/bin/sh\n' >"$tmp/sleep"
  chmod +x "$tmp/sleep"
  export PATH="$tmp:$PATH" GITHUB_REPOSITORY=test/web
  printf -v TEST_EVENT_SHA '%040d' 1
  printf -v TEST_OTHER_SHA '%040d' 2
  printf -v TEST_EVENT_DIGEST '%064d' 1
  printf -v TEST_LATEST_DIGEST '%064d' 2
  printf -v TEST_PUBLISHED_DIGEST '%064d' 3
  export TEST_EVENT_SHA TEST_OTHER_SHA TEST_EVENT_DIGEST TEST_LATEST_DIGEST TEST_PUBLISHED_DIGEST
  TEST_PIN_PREFIX="$(publisher_pin_prefix)"
  export TEST_PIN_PREFIX
  export RUN_ID=100 RUN_HEAD_SHA="$TEST_EVENT_SHA"
  export TEST_EVENT_RUN_ID=100 TEST_EVENT_PUBLICATION=true
  export TEST_EVENT_JOB_CONCLUSION=success
  export TEST_LATEST_RUN_ID=200 TEST_LATEST_SHA="$TEST_OTHER_SHA" TEST_LATEST_PUBLICATION=true
  export TEST_PUBLISHED_RUN_ID=300 TEST_PUBLISHED_SHA="$TEST_EVENT_SHA" TEST_PUBLISHED_PUBLICATION=false
  export TEST_UNPUBLISHED_RUN_ID=999 TEST_COMPARISON GITHUB_EVENT_NAME
  export GITHUB_OUTPUT="$tmp/output" GITHUB_RUN_ATTEMPT=1 GH_TOKEN=test TEST_RUNS

  local expected expected_run_id expected_digest expected_name status
  unset WEB_ORIGIN
  GITHUB_EVENT_NAME=workflow_run
  TEST_EVENT_PUBLICATION=true
  TEST_LATEST_PUBLICATION=true
  TEST_UNPUBLISHED_RUN_ID=999
  for status in ahead identical behind; do
    TEST_COMPARISON="$status"
    TEST_LATEST_SHA="$TEST_OTHER_SHA"
    if [[ "$status" == identical ]]; then
      TEST_LATEST_SHA="$TEST_EVENT_SHA"
    fi
    TEST_RUNS="$TEST_LATEST_RUN_ID"$'\t'"$TEST_LATEST_SHA"$'\n'"$RUN_ID"$'\t'"$RUN_HEAD_SHA"
    expected="$RUN_HEAD_SHA"
    expected_run_id="$RUN_ID"
    expected_digest="$TEST_EVENT_DIGEST"
    if [[ "$status" == ahead ]]; then
      expected="$TEST_LATEST_SHA"
      expected_run_id="$TEST_LATEST_RUN_ID"
      expected_digest="$TEST_LATEST_DIGEST"
    elif [[ "$status" == identical ]]; then
      expected="$TEST_LATEST_SHA"
      expected_run_id="$TEST_LATEST_RUN_ID"
      expected_digest="$TEST_LATEST_DIGEST"
    fi
    : >"$GITHUB_OUTPUT"
    local resolver_output=/dev/null
    if [[ "$status" == behind ]]; then
      resolver_output="$tmp/behind.out"
    fi
    bash -euo pipefail "$tmp/target.sh" >"$resolver_output"
    grep -Fxq "sha=$expected" "$GITHUB_OUTPUT" || fail "wrong SHA for workflow_run comparison $status"
    grep -Fxq "run_id=$expected_run_id" "$GITHUB_OUTPUT" || fail "wrong publication run for comparison $status"
    expected_name="$TEST_PIN_PREFIX$expected-$expected_digest"
    grep -Fxq "artifact_name=$expected_name" "$GITHUB_OUTPUT" || fail "wrong image pin for workflow_run comparison $status"
    grep -Fxq "image_digest=$expected_digest" "$GITHUB_OUTPUT" || fail "wrong image digest for workflow_run comparison $status"
    grep -Fxq 'origin=k3s' "$GITHUB_OUTPUT" || fail "unset WEB_ORIGIN must default to k3s for comparison $status"
    if [[ "$status" == behind ]]; then
      grep -Fq "latest publication $TEST_LATEST_SHA is behind; keeping event SHA $RUN_HEAD_SHA" "$tmp/behind.out" ||
        fail 'a behind comparison must log the event SHA it keeps'
    fi
  done

  TEST_COMPARISON=diverged
  TEST_RUNS="$TEST_LATEST_RUN_ID"$'\t'"$TEST_OTHER_SHA"$'\n'"$RUN_ID"$'\t'"$RUN_HEAD_SHA"
  if bash -euo pipefail "$tmp/target.sh" >"$tmp/diverged.out" 2>&1; then
    fail 'a diverged publication comparison must fail the deploy'
  fi
  grep -Fq '::error::publication commits' "$tmp/diverged.out" ||
    fail 'a diverged publication comparison must explain the failure'

  TEST_COMPARISON=api-error
  if bash -euo pipefail "$tmp/target.sh" >/dev/null; then
    fail 'a failed forge comparison must fail the deploy'
  fi

  # Dispatch finds the newest run that actually published a web image pin.
  TEST_PUBLISHED_RUN_ID=100
  TEST_PUBLISHED_SHA="$TEST_EVENT_SHA"
  TEST_PUBLISHED_PUBLICATION=true
  TEST_UNPUBLISHED_RUN_ID=200
  TEST_LATEST_RUN_ID=200
  TEST_LATEST_SHA="$TEST_OTHER_SHA"
  TEST_LATEST_PUBLICATION=false
  TEST_RUNS="$TEST_UNPUBLISHED_RUN_ID"$'\t'"$TEST_OTHER_SHA"$'\n'"$TEST_PUBLISHED_RUN_ID"$'\t'"$TEST_EVENT_SHA"
  GITHUB_EVENT_NAME=workflow_dispatch
  RUN_ID=
  RUN_HEAD_SHA=
  TEST_EVENT_RUN_ID=
  TEST_EVENT_PUBLICATION=false
  : >"$GITHUB_OUTPUT"
  bash -euo pipefail "$tmp/target.sh" >/dev/null
  grep -Fxq "sha=$TEST_EVENT_SHA" "$GITHUB_OUTPUT" || fail 'dispatch must skip a newer run with no web image pin'
  grep -Fxq "run_id=$TEST_PUBLISHED_RUN_ID" "$GITHUB_OUTPUT" || fail 'dispatch must select the latest published web image pin'
  expected_name="$TEST_PIN_PREFIX$TEST_EVENT_SHA-$TEST_PUBLISHED_DIGEST"
  grep -Fxq "artifact_name=$expected_name" "$GITHUB_OUTPUT" || fail 'dispatch selected the wrong image pin'
  grep -Fxq "image_digest=$TEST_PUBLISHED_DIGEST" "$GITHUB_OUTPUT" || fail 'dispatch selected the wrong image digest'

  # A published event is not displaced by a newer run without a pin.
  GITHUB_EVENT_NAME=workflow_run
  RUN_ID=100
  RUN_HEAD_SHA="$TEST_EVENT_SHA"
  TEST_EVENT_RUN_ID=100
  TEST_EVENT_PUBLICATION=true
  TEST_EVENT_JOB_CONCLUSION=success
  TEST_LATEST_RUN_ID=200
  TEST_LATEST_SHA="$TEST_OTHER_SHA"
  TEST_LATEST_PUBLICATION=false
  TEST_RUNS="$TEST_LATEST_RUN_ID"$'\t'"$TEST_LATEST_SHA"$'\n'"$RUN_ID"$'\t'"$RUN_HEAD_SHA"
  TEST_COMPARISON=identical
  : >"$GITHUB_OUTPUT"
  bash -euo pipefail "$tmp/target.sh" >/dev/null
  grep -Fxq 'skip=false' "$GITHUB_OUTPUT" || fail 'a published event must deploy when a newer run has no pin'
  grep -Fxq "sha=$TEST_EVENT_SHA" "$GITHUB_OUTPUT" || fail 'the published event must keep its SHA when the newer run has no pin'

  # A successful publication with no artifact pin must fail closed.
  TEST_EVENT_RUN_ID="$TEST_UNPUBLISHED_RUN_ID"
  TEST_EVENT_JOB_CONCLUSION=success
  RUN_ID="$TEST_UNPUBLISHED_RUN_ID"
  RUN_HEAD_SHA="$TEST_OTHER_SHA"
  : >"$GITHUB_OUTPUT"
  if bash -euo pipefail "$tmp/target.sh" >"$tmp/missing-pin.out" 2>&1; then
    fail 'a successful publisher without its image pin must fail'
  fi
  if grep -Fxq 'skip=true' "$GITHUB_OUTPUT"; then
    fail 'a successful publisher without its image pin must not be skipped'
  fi
  grep -Fq '::error::web image publication job succeeded' "$tmp/missing-pin.out" ||
    fail 'a successful publisher without its image pin must explain the error'

  # An unavailable publication-job API must fail instead of skipping an unverified event.
  TEST_EVENT_RUN_ID="$TEST_UNPUBLISHED_RUN_ID"
  TEST_EVENT_JOB_CONCLUSION=success
  RUN_ID="$TEST_UNPUBLISHED_RUN_ID"
  RUN_HEAD_SHA="$TEST_OTHER_SHA"
  export TEST_JOBS_API_FAILURE=true
  : >"$GITHUB_OUTPUT"
  if bash -euo pipefail "$tmp/target.sh" >"$tmp/event-jobs-api.out" 2>&1; then
    fail 'a publication-job API failure must fail the event resolver'
  else
    status=$?
  fi
  [[ "$status" == 1 ]] || fail 'a publication-job API failure must exit 1'
  if grep -Fxq 'skip=true' "$GITHUB_OUTPUT"; then
    fail 'a publication-job API failure must not skip the deploy'
  fi
  grep -Fq '::error::could not verify the web image publication job' "$tmp/event-jobs-api.out" ||
    fail 'a publication-job API failure must have a distinct diagnostic'
  unset TEST_JOBS_API_FAILURE

  # An unexpected publication-job conclusion must also fail closed.
  TEST_EVENT_JOB_CONCLUSION=failure
  : >"$GITHUB_OUTPUT"
  if bash -euo pipefail "$tmp/target.sh" >"$tmp/event-unexpected-conclusion.out" 2>&1; then
    fail 'an unexpected publication-job conclusion must fail the event resolver'
  else
    status=$?
  fi
  [[ "$status" == 1 ]] || fail 'an unexpected publication-job conclusion must exit 1'
  if grep -Fxq 'skip=true' "$GITHUB_OUTPUT"; then
    fail 'an unexpected publication-job conclusion must not skip the deploy'
  fi
  grep -Fq "::error::web image publication job in run $TEST_UNPUBLISHED_RUN_ID has unexpected conclusion 'failure'" \
    "$tmp/event-unexpected-conclusion.out" ||
    fail 'an unexpected publication-job conclusion must explain the error'

  # An unpublished event skips before deployment serialization.
  GITHUB_EVENT_NAME=workflow_run
  RUN_ID="$TEST_UNPUBLISHED_RUN_ID"
  RUN_HEAD_SHA="$TEST_OTHER_SHA"
  TEST_EVENT_RUN_ID="$TEST_UNPUBLISHED_RUN_ID"
  TEST_EVENT_JOB_CONCLUSION=skipped
  : >"$GITHUB_OUTPUT"
  bash -euo pipefail "$tmp/target.sh" >/dev/null
  grep -Fxq 'skip=true' "$GITHUB_OUTPUT" || fail 'an unpublished workflow_run must be skipped'
  if grep -q '^sha=' "$GITHUB_OUTPUT"; then
    fail 'an unpublished workflow_run must not select a deploy SHA'
  fi

  # An event-run artifacts API error is operational, never an unpublished skip.
  RUN_ID="$TEST_UNPUBLISHED_RUN_ID"
  RUN_HEAD_SHA="$TEST_OTHER_SHA"
  TEST_EVENT_RUN_ID="$TEST_UNPUBLISHED_RUN_ID"
  TEST_EVENT_PUBLICATION=false
  export TEST_ARTIFACT_API_FAILURE_RUN_ID="$TEST_UNPUBLISHED_RUN_ID"
  : >"$GITHUB_OUTPUT"
  if bash -euo pipefail "$tmp/target.sh" >"$tmp/event-artifact-api.out" 2>&1; then
    fail 'an event artifacts API failure must fail the target resolver'
  else
    status=$?
  fi
  [[ "$status" == 1 ]] || fail 'an event artifacts API failure must exit 1'
  if grep -Fxq 'skip=true' "$GITHUB_OUTPUT"; then
    fail 'an event artifacts API failure must not skip the deploy'
  fi
  grep -Fq "::error::could not verify the web image pin for publication run $TEST_UNPUBLISHED_RUN_ID" \
    "$tmp/event-artifact-api.out" ||
    fail 'an event artifacts API failure must have a distinct diagnostic'
  unset TEST_ARTIFACT_API_FAILURE_RUN_ID

  # Artifacts API errors are operational failures, never a no-pin skip.
  GITHUB_EVENT_NAME=workflow_dispatch
  TEST_RUNS="$TEST_LATEST_RUN_ID"$'\t'"$TEST_OTHER_SHA"
  TEST_LATEST_PUBLICATION=true
  export TEST_ARTIFACT_API_FAILURE_RUN_ID="$TEST_LATEST_RUN_ID"
  : >"$GITHUB_OUTPUT"
  if bash -euo pipefail "$tmp/target.sh" >"$tmp/artifact-api.out" 2>&1; then
    fail 'an artifacts API failure must fail the deploy target resolver'
  fi
  if grep -Fxq 'skip=true' "$GITHUB_OUTPUT"; then
    fail 'an artifacts API failure must not skip the deploy'
  fi
  grep -Fq '::error::could not query or validate successful web image publications' "$tmp/artifact-api.out" ||
    fail 'an artifacts API failure must have a distinct diagnostic'
  unset TEST_ARTIFACT_API_FAILURE_RUN_ID

  export TEST_ARTIFACT_API_MALFORMED_RUN_ID="$TEST_LATEST_RUN_ID"
  : >"$GITHUB_OUTPUT"
  if bash -euo pipefail "$tmp/target.sh" >"$tmp/artifact-malformed.out" 2>&1; then
    fail 'malformed artifacts metadata must fail the deploy target resolver'
  fi
  if grep -Fxq 'skip=true' "$GITHUB_OUTPUT"; then
    fail 'malformed artifacts metadata must not skip the deploy'
  fi
  grep -Fq '::error::could not query or validate successful web image publications' "$tmp/artifact-malformed.out" ||
    fail 'malformed artifacts metadata must have a distinct diagnostic'
  unset TEST_ARTIFACT_API_MALFORMED_RUN_ID

  # A delayed deployment refreshes to the latest descendant after acquiring the slot.
  GITHUB_EVENT_NAME=workflow_run
  RUN_ID=100
  RUN_HEAD_SHA="$TEST_EVENT_SHA"
  TEST_EVENT_RUN_ID=100
  TEST_EVENT_PUBLICATION=true
  TEST_LATEST_RUN_ID=400
  TEST_LATEST_SHA="$TEST_OTHER_SHA"
  TEST_LATEST_DIGEST="$TEST_PUBLISHED_DIGEST"
  TEST_LATEST_PUBLICATION=true
  TEST_COMPARISON=ahead
  TEST_RUNS="$TEST_LATEST_RUN_ID"$'\t'"$TEST_LATEST_SHA"$'\n'"$RUN_ID"$'\t'"$RUN_HEAD_SHA"
  BASE_SHA="$TEST_EVENT_SHA"
  BASE_RUN_ID=100
  BASE_ARTIFACT_NAME="$TEST_PIN_PREFIX$TEST_EVENT_SHA-$TEST_EVENT_DIGEST"
  BASE_IMAGE_DIGEST="$TEST_EVENT_DIGEST"
  export BASE_SHA BASE_RUN_ID BASE_ARTIFACT_NAME BASE_IMAGE_DIGEST
  : >"$GITHUB_OUTPUT"
  bash -euo pipefail "$tmp/refresh.sh" >/dev/null
  grep -Fxq "sha=$TEST_OTHER_SHA" "$GITHUB_OUTPUT" || fail 'post-slot refresh must select the latest descendant'
  grep -Fxq "run_id=$TEST_LATEST_RUN_ID" "$GITHUB_OUTPUT" || fail 'post-slot refresh must use the latest publication run'
  expected_name="$TEST_PIN_PREFIX$TEST_OTHER_SHA-$TEST_PUBLISHED_DIGEST"
  grep -Fxq "artifact_name=$expected_name" "$GITHUB_OUTPUT" || fail 'post-slot refresh must download the latest image pin'
  grep -Fxq "image_digest=$TEST_PUBLISHED_DIGEST" "$GITHUB_OUTPUT" || fail 'post-slot refresh must use the latest image digest'

  TEST_COMPARISON=behind
  : >"$GITHUB_OUTPUT"
  bash -euo pipefail "$tmp/refresh.sh" >"$tmp/refresh-behind.out"
  grep -Fxq "sha=$BASE_SHA" "$GITHUB_OUTPUT" || fail 'post-slot refresh must retain its pre-resolved SHA when latest is behind'
  grep -Fq "latest publication $TEST_LATEST_SHA is behind; keeping pre-resolved SHA $BASE_SHA" "$tmp/refresh-behind.out" ||
    fail 'post-slot refresh must log the pre-resolved SHA it keeps'

  TEST_COMPARISON=diverged
  if bash -euo pipefail "$tmp/refresh.sh" >"$tmp/refresh-diverged.out" 2>&1; then
    fail 'a diverged post-slot comparison must fail the deploy'
  fi
  grep -Fq '::error::publication commits' "$tmp/refresh-diverged.out" ||
    fail 'a diverged post-slot comparison must explain the failure'

  TEST_COMPARISON=ahead
  export TEST_ARTIFACT_API_FAILURE_RUN_ID="$TEST_LATEST_RUN_ID"
  if bash -euo pipefail "$tmp/refresh.sh" >"$tmp/refresh-api.out" 2>&1; then
    fail 'a post-slot artifacts API failure must fail the deploy'
  fi
  grep -Fq '::error::could not query or validate successful web image publications' "$tmp/refresh-api.out" ||
    fail 'a post-slot artifacts API failure must have a distinct diagnostic'
  unset TEST_ARTIFACT_API_FAILURE_RUN_ID

  # A passing server error on any read is retried; a lasting one still fails closed.
  local api_read script
  export TEST_TRANSIENT_PATH TEST_TRANSIENT_COUNTER="$tmp/transient-failures"
  for script in target refresh; do
    for api_read in /actions/workflows/private-artifact.yml/runs /artifacts /compare/; do
      TEST_TRANSIENT_PATH="$api_read"
      echo 2 >"$TEST_TRANSIENT_COUNTER"
      : >"$GITHUB_OUTPUT"
      bash -euo pipefail "$tmp/$script.sh" >"$tmp/transient.out" 2>&1 ||
        fail "$script must retry a passing server error on $api_read"
      grep -Fxq "sha=$TEST_OTHER_SHA" "$GITHUB_OUTPUT" || fail "$script selected the wrong SHA after retrying $api_read"
      echo 3 >"$TEST_TRANSIENT_COUNTER"
      if bash -euo pipefail "$tmp/$script.sh" >"$tmp/transient.out" 2>&1; then
        fail "$script must fail after three server errors on $api_read"
      fi
    done
  done

  RUN_ID="$TEST_UNPUBLISHED_RUN_ID"
  RUN_HEAD_SHA="$TEST_OTHER_SHA"
  TEST_EVENT_RUN_ID="$TEST_UNPUBLISHED_RUN_ID"
  TEST_EVENT_JOB_CONCLUSION=skipped
  TEST_TRANSIENT_PATH=/jobs
  echo 2 >"$TEST_TRANSIENT_COUNTER"
  : >"$GITHUB_OUTPUT"
  bash -euo pipefail "$tmp/target.sh" >"$tmp/transient.out" 2>&1 ||
    fail 'target must retry a passing server error on the publication job query'
  grep -Fxq 'skip=true' "$GITHUB_OUTPUT" || fail 'a retried publication job query must still skip an unpublished run'
  unset TEST_TRANSIENT_PATH

  RUN_HEAD_SHA=null
  if bash -euo pipefail "$tmp/target.sh" >/dev/null; then
    fail 'an invalid publication event SHA must fail the deploy'
  fi

  RUN_ID=100
  RUN_HEAD_SHA="$TEST_EVENT_SHA"
  TEST_EVENT_RUN_ID=100
  TEST_EVENT_PUBLICATION=true
  TEST_LATEST_RUN_ID=200
  TEST_LATEST_SHA="$TEST_EVENT_SHA"
  TEST_LATEST_PUBLICATION=true
  TEST_RUNS="$TEST_LATEST_RUN_ID"$'\t'"$TEST_LATEST_SHA"$'\n'"$RUN_ID"$'\t'"$RUN_HEAD_SHA"
  TEST_COMPARISON=identical
  export WEB_ORIGIN=pages
  : >"$GITHUB_OUTPUT"
  bash -euo pipefail "$tmp/target.sh" >/dev/null
  grep -Fxq 'origin=pages' "$GITHUB_OUTPUT" || fail 'the Pages origin setting must reach the deploy jobs'

  export WEB_ORIGIN=invalid
  if bash -euo pipefail "$tmp/target.sh" >"$tmp/invalid-origin.out" 2>&1; then
    fail 'an unsupported WEB_ORIGIN value must fail the deploy target resolver'
  fi
  grep -Fq '::error::WEB_ORIGIN must be k3s or pages' "$tmp/invalid-origin.out" ||
    fail 'an unsupported WEB_ORIGIN value must have a distinct diagnostic'
)

check_kubeconfig_validation() (
  set -euo pipefail
  local tmp good_config config case_name expected_host
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  query '.jobs.deploy-web.steps[] | select(.name == "Install the deploy kubeconfig") | .run' >"$tmp/install.sh"
  good_config='{"apiVersion":"v1","kind":"Config","clusters":[{"name":"k3s","cluster":{"server":"https://teagram.tailaa4918.ts.net:6443","certificate-authority-data":"ZHVtbXktY2E="}}],"contexts":[{"name":"deploy","context":{"cluster":"k3s","user":"deploy"}}],"current-context":"deploy","users":[{"name":"deploy","user":{}}]}'
  export RUNNER_TEMP="$tmp" GITHUB_ENV="$tmp/env"
  : >"$GITHUB_ENV"
  : >"$tmp/output"
  GITHUB_OUTPUT="$tmp/output" KUBECONFIG_CONTENT="$good_config" bash -euo pipefail "$tmp/install.sh" >"$tmp/good.log" 2>&1 ||
    fail 'a CA-pinned kubeconfig for the tailnet API must pass validation'
  grep -Fxq "KUBECONFIG=$tmp/k8s/config" "$GITHUB_ENV" || fail 'validated kubeconfig must be exported'
  printf -v expected_host '%s=%s' api_host teagram.tailaa4918.ts.net
  grep -Fxq "$expected_host" "$tmp/output" || fail 'validated API host must be exposed for the ping'
  [[ "$(stat -c '%a' "$tmp/k8s/config")" == 600 ]] || fail 'the kubeconfig must be private to the runner'

  for case_name in wrong_server missing_ca empty_ca insecure_true insecure_false missing_context empty; do
    case "$case_name" in
      wrong_server) config="$(jq -c '.clusters[0].cluster.server = "https://wrong.example:6443"' <<<"$good_config")" ;;
      missing_ca) config="$(jq -c 'del(.clusters[0].cluster."certificate-authority-data")' <<<"$good_config")" ;;
      empty_ca) config="$(jq -c '.clusters[0].cluster."certificate-authority-data" = ""' <<<"$good_config")" ;;
      insecure_true) config="$(jq -c '.clusters[0].cluster."insecure-skip-tls-verify" = true' <<<"$good_config")" ;;
      insecure_false) config="$(jq -c '.clusters[0].cluster."insecure-skip-tls-verify" = false' <<<"$good_config")" ;;
      missing_context) config="$(jq -c 'del(."current-context")' <<<"$good_config")" ;;
      empty) config='' ;;
    esac
    : >"$GITHUB_ENV"
    : >"$tmp/output"
    if GITHUB_OUTPUT="$tmp/output" KUBECONFIG_CONTENT="$config" bash -euo pipefail "$tmp/install.sh" >"$tmp/$case_name.log" 2>&1; then
      fail "kubeconfig validation accepted $case_name"
    fi
    [[ ! -s "$GITHUB_ENV" && ! -s "$tmp/output" ]] ||
      fail "kubeconfig validation exported values for $case_name"
  done
)

check_legacy_route_references() {
  local matches status
  if matches="$(git grep --untracked --exclude-standard -I -l -F \
    -e "${legacy_routes[0]}" -e "${legacy_routes[1]}" -- .)"; then
    fail "legacy route reference found in $matches"
  else
    status=$?
    [[ "$status" == 1 ]] || fail 'could not scan repository files for legacy route references'
  fi
}

check_legacy_deploy_identity_references() {
  local identity matches status
  identity="${legacy_deploy_identity[0]}${legacy_deploy_identity[1]}"
  if matches="$(grep -RIEil -- "$identity" "$workflow" "$identity_scan_root/.github/workflows" \
    "$identity_scan_root/.github/scripts" "$identity_scan_root/deploy")"; then
    fail "legacy deploy identity reference found in $matches"
  else
    status=$?
    [[ "$status" == 1 ]] || fail 'could not scan deploy workflows and scripts for legacy identity references'
  fi
}

check_deploy_identity_guard_behavior() (
  set -euo pipefail
  local tmp expected_identity legacy_pin
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  expected_identity='system:serviceaccount:teagram:teagram-web-deployer'
  legacy_pin="$tmp/legacy-pin"
  mkdir -p "$legacy_pin"
  query '.jobs.deploy-web.steps[] | select(.name == "Verify deploy kubeconfig identity and permissions") | .env.WEB_ORIGIN' >"$tmp/origin-env"
  [[ "$(cat "$tmp/origin-env")" == '${{ needs.check-published-image-pin.outputs.origin }}' ]] ||
    fail 'the deploy identity guard must receive the selected origin mode'
  query '.jobs.deploy-web.steps[] | select(.name == "Verify deploy kubeconfig identity and permissions") | .run' >"$tmp/guard.sh"
  [[ ! -e "$legacy_pin/.github/scripts/verify-deploy-identity.sh" ]] ||
    fail 'the legacy pin fixture must not contain the deploy identity guard script'
  mkdir -p "$tmp/bin"
  cat >"$tmp/bin/kubectl" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >>"${TEST_KUBECTL_LOG:?}"
case "$*" in
  'auth whoami -o jsonpath={.status.userInfo.username}')
    [[ "${TEST_WHOAMI_FAIL:-false}" != true ]] || exit 1
    printf '%s' "${TEST_IDENTITY:-system:serviceaccount:teagram:teagram-web-deployer}"
    ;;
  'auth can-i get secrets -n teagram')
    [[ "${TEST_SECRETS_FAIL:-false}" != true ]] || exit 1
    secret_access="${TEST_SECRET_ACCESS:-no}"
    printf '%s\n' "$secret_access"
    if [[ "$secret_access" == no ]]; then
      exit 1
    fi
    ;;
  'auth can-i get secrets -n web-failover')
    [[ "${TEST_FAILOVER_SECRETS_FAIL:-false}" != true ]] || exit 1
    failover_secret_access="${TEST_FAILOVER_SECRET_ACCESS:-no}"
    printf '%s\n' "$failover_secret_access"
    if [[ "$failover_secret_access" == no ]]; then
      exit 1
    fi
    ;;
  'auth can-i get secrets/web-failover-token -n web-failover')
    [[ "${TEST_FAILOVER_TOKEN_FAIL:-false}" != true ]] || exit 1
    failover_token_access="${TEST_FAILOVER_TOKEN_ACCESS:-no}"
    printf '%s\n' "$failover_token_access"
    if [[ "$failover_token_access" == no ]]; then
      exit 1
    fi
    ;;
  'auth can-i create pods -n teagram')
    [[ "${TEST_PODS_FAIL:-false}" != true ]] || exit 1
    pod_access="${TEST_POD_ACCESS:-no}"
    printf '%s\n' "$pod_access"
    if [[ "$pod_access" == no ]]; then
      exit 1
    fi
    ;;
  'auth can-i create pods -n web-failover')
    [[ "${TEST_FAILOVER_PODS_FAIL:-false}" != true ]] || exit 1
    failover_pod_access="${TEST_FAILOVER_POD_ACCESS:-no}"
    printf '%s\n' "$failover_pod_access"
    if [[ "$failover_pod_access" == no ]]; then
      exit 1
    fi
    ;;
  'auth can-i get services/teagram-web:http --subresource=proxy -n teagram')
    proxy_access="${TEST_PROXY_ACCESS:-yes}"
    printf '%s\n' "$proxy_access"
    if [[ "$proxy_access" == no ]]; then
      exit 1
    fi
    ;;
  'auth can-i get pods -n teagram')
    pod_read_access="${TEST_POD_READ_ACCESS:-no}"
    printf '%s\n' "$pod_read_access"
    if [[ "$pod_read_access" == no ]]; then
      exit 1
    fi
    ;;
  'auth can-i create pods --subresource=portforward -n teagram')
    port_forward_access="${TEST_PORT_FORWARD_ACCESS:-no}"
    printf '%s\n' "$port_forward_access"
    if [[ "$port_forward_access" == no ]]; then
      exit 1
    fi
    ;;
  *)
    echo "unexpected kubectl invocation: $*" >&2
    exit 2
    ;;
esac
SH
  chmod +x "$tmp/bin/kubectl"

  run_identity_guard() {
    local output="$1" status web_origin=pages variable
    shift
    for variable in "$@"; do
      if [[ "$variable" == TEST_WEB_ORIGIN=* ]]; then
        web_origin="${variable#TEST_WEB_ORIGIN=}"
      fi
    done
    : >"$tmp/calls"
    if (
      cd "$legacy_pin"
      env PATH="$tmp/bin:$PATH" TEST_KUBECTL_LOG="$tmp/calls" WEB_ORIGIN="$web_origin" "$@" \
        bash "$tmp/guard.sh" >"$output" 2>&1
    ); then
      return 0
    else
      status=$?
      return "$status"
    fi
  }

  if ! run_identity_guard "$tmp/success.log" TEST_IDENTITY="$expected_identity" \
    TEST_SECRET_ACCESS=no TEST_FAILOVER_SECRET_ACCESS=no TEST_FAILOVER_TOKEN_ACCESS=no \
    TEST_POD_ACCESS=no TEST_FAILOVER_POD_ACCESS=no TEST_PROXY_ACCESS=yes \
    TEST_POD_READ_ACCESS=no TEST_PORT_FORWARD_ACCESS=no; then
    fail 'the deploy identity guard must accept the web identity with least-privilege access in both namespaces'
  fi
  cat >"$tmp/expected-calls" <<'EOF'
auth whoami -o jsonpath={.status.userInfo.username}
auth can-i get secrets -n teagram
auth can-i get secrets -n web-failover
auth can-i get secrets/web-failover-token -n web-failover
auth can-i create pods -n teagram
auth can-i create pods -n web-failover
auth can-i get services/teagram-web:http --subresource=proxy -n teagram
auth can-i get pods -n teagram
auth can-i create pods --subresource=portforward -n teagram
EOF
  diff -u "$tmp/expected-calls" "$tmp/calls" >/dev/null ||
    fail 'the deploy identity guard must run each identity and permission check'

  if ! run_identity_guard "$tmp/k3s-proxy-denied.log" TEST_WEB_ORIGIN=k3s \
    TEST_IDENTITY="$expected_identity" TEST_SECRET_ACCESS=no TEST_POD_ACCESS=no TEST_PROXY_ACCESS=no \
    TEST_POD_READ_ACCESS=no TEST_PORT_FORWARD_ACCESS=no; then
    fail 'the default k3s deploy identity guard must pass when service proxy access is denied'
  fi
  cat >"$tmp/expected-k3s-calls" <<'EOF'
auth whoami -o jsonpath={.status.userInfo.username}
auth can-i get secrets -n teagram
auth can-i get secrets -n web-failover
auth can-i get secrets/web-failover-token -n web-failover
auth can-i create pods -n teagram
auth can-i create pods -n web-failover
auth can-i get pods -n teagram
auth can-i create pods --subresource=portforward -n teagram
EOF
  diff -u "$tmp/expected-k3s-calls" "$tmp/calls" >/dev/null ||
    fail 'the k3s deploy identity guard must not require service proxy access'

  if run_identity_guard "$tmp/whoami-failure.log" TEST_IDENTITY=unexpected; then
    fail 'the deploy identity guard accepted an unexpected kubeconfig identity'
  fi
  grep -Fq '::error::kubectl auth whoami returned unexpected; expected' "$tmp/whoami-failure.log" ||
    fail 'an identity mismatch must report the returned and expected kubectl auth whoami values'

  if run_identity_guard "$tmp/whoami-command-error.log" TEST_WHOAMI_FAIL=true; then
    fail 'the deploy identity guard accepted a kubectl auth whoami error'
  fi
  grep -Fq '::error::kubectl auth whoami failed' "$tmp/whoami-command-error.log" ||
    fail 'a kubectl auth whoami error must name the failed check'

  if run_identity_guard "$tmp/secrets-failure.log" TEST_SECRET_ACCESS=yes; then
    fail 'the deploy identity guard accepted secret access'
  fi
  grep -Fq '::error::kubectl auth can-i get secrets -n teagram failed' "$tmp/secrets-failure.log" ||
    fail 'unexpected secret access must name the failed kubectl auth can-i check'

  if run_identity_guard "$tmp/secrets-command-error.log" TEST_SECRETS_FAIL=true; then
    fail 'the deploy identity guard accepted a kubectl auth can-i secrets error'
  fi
  grep -Fq '::error::kubectl auth can-i get secrets -n teagram failed' "$tmp/secrets-command-error.log" ||
    fail 'a kubectl auth can-i secrets error must name the failed check'

  if run_identity_guard "$tmp/failover-secrets-failure.log" TEST_FAILOVER_SECRET_ACCESS=yes; then
    fail 'the deploy identity guard accepted secret access in the failover namespace'
  fi
  grep -Fq '::error::kubectl auth can-i get secrets -n web-failover failed' "$tmp/failover-secrets-failure.log" ||
    fail 'unexpected failover namespace secret access must name the failed check'

  if run_identity_guard "$tmp/failover-secrets-command-error.log" TEST_FAILOVER_SECRETS_FAIL=true; then
    fail 'the deploy identity guard accepted a failover namespace secret authorization error'
  fi
  grep -Fq '::error::kubectl auth can-i get secrets -n web-failover failed' "$tmp/failover-secrets-command-error.log" ||
    fail 'a failover namespace secret authorization error must name the failed check'

  if run_identity_guard "$tmp/failover-token-failure.log" TEST_FAILOVER_TOKEN_ACCESS=yes; then
    fail 'the deploy identity guard accepted access to the failover token Secret'
  fi
  grep -Fq '::error::kubectl auth can-i get secrets/web-failover-token -n web-failover failed' "$tmp/failover-token-failure.log" ||
    fail 'unexpected failover token Secret access must name the failed check'

  if run_identity_guard "$tmp/failover-token-command-error.log" TEST_FAILOVER_TOKEN_FAIL=true; then
    fail 'the deploy identity guard accepted a failover token authorization error'
  fi
  grep -Fq '::error::kubectl auth can-i get secrets/web-failover-token -n web-failover failed' "$tmp/failover-token-command-error.log" ||
    fail 'a failover token authorization error must name the failed check'

  if run_identity_guard "$tmp/pods-failure.log" TEST_POD_ACCESS=yes; then
    fail 'the deploy identity guard accepted pod creation access'
  fi
  grep -Fq '::error::kubectl auth can-i create pods -n teagram failed' "$tmp/pods-failure.log" ||
    fail 'unexpected pod creation access must name the failed kubectl auth can-i check'

  if run_identity_guard "$tmp/pods-command-error.log" TEST_PODS_FAIL=true; then
    fail 'the deploy identity guard accepted a kubectl auth can-i pods error'
  fi
  grep -Fq '::error::kubectl auth can-i create pods -n teagram failed' "$tmp/pods-command-error.log" ||
    fail 'a kubectl auth can-i pods error must name the failed check'

  if run_identity_guard "$tmp/failover-pods-failure.log" TEST_FAILOVER_POD_ACCESS=yes; then
    fail 'the deploy identity guard accepted pod creation in the failover namespace'
  fi
  grep -Fq '::error::kubectl auth can-i create pods -n web-failover failed' "$tmp/failover-pods-failure.log" ||
    fail 'unexpected failover namespace pod access must name the failed check'

  if run_identity_guard "$tmp/failover-pods-command-error.log" TEST_FAILOVER_PODS_FAIL=true; then
    fail 'the deploy identity guard accepted a failover namespace pod authorization error'
  fi
  grep -Fq '::error::kubectl auth can-i create pods -n web-failover failed' "$tmp/failover-pods-command-error.log" ||
    fail 'a failover namespace pod authorization error must name the failed check'

  if run_identity_guard "$tmp/proxy-failure.log" TEST_WEB_ORIGIN=pages TEST_PROXY_ACCESS=no; then
    fail 'the deploy identity guard accepted a denied service proxy permission'
  fi
  grep -Fq '::error::kubectl auth can-i get services/teagram-web:http --subresource=proxy -n teagram failed' "$tmp/proxy-failure.log" ||
    fail 'a denied service proxy permission must name the failed check'

  if run_identity_guard "$tmp/pod-read-failure.log" TEST_POD_READ_ACCESS=yes; then
    fail 'the deploy identity guard accepted get pods access'
  fi
  grep -Fq '::error::kubectl auth can-i get pods -n teagram failed; expected no' "$tmp/pod-read-failure.log" ||
    fail 'unexpected get pods access must name the failed check'

  if run_identity_guard "$tmp/port-forward-failure.log" TEST_PORT_FORWARD_ACCESS=yes; then
    fail 'the deploy identity guard accepted pod port-forward access'
  fi
  grep -Fq '::error::kubectl auth can-i create pods --subresource=portforward -n teagram failed; expected no' "$tmp/port-forward-failure.log" ||
    fail 'unexpected pod port-forward access must name the failed check'
)

legacy_route_self_test() (
  set -euo pipefail
  local tmp fixture route
  local fixtures=(
    .github/workflows/nested/probe.yml
    .github/scripts/nested/probe.sh
    deploy/k8s/render.py
    scripts/nested/probe.mjs
    tools/nested/probe
  )
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  cp -a .github "$tmp/.github"
  mkdir -p "$tmp/deploy"
  cp -a deploy/teagram-web "$tmp/deploy/teagram-web"
  git -C "$tmp" init --quiet
  for fixture in "${fixtures[@]}"; do
    mkdir -p "$tmp/$(dirname "$fixture")"
    : >"$tmp/$fixture"
  done
  git -C "$tmp" add .github deploy scripts
  run_fixture_contract() (
    cd "$tmp"
    unset DEPLOY_WORKFLOW PRIVATE_ARTIFACT_WORKFLOW REPOSITORY_CI_WORKFLOW DEPLOYMENT_STACK_WORKFLOW SKIP_PUBLICATION_CALL_GRAPH
    bash .github/scripts/test-deploy-workflow-contract.sh --contract-only
  )
  run_fixture_contract >"$tmp/scan.log" 2>&1 || fail 'clean legacy route fixture must pass the contract'
  for fixture in "${fixtures[@]}"; do
    for route in "${legacy_routes[@]}"; do
      printf '%s\n' "$route" >"$tmp/$fixture"
      if run_fixture_contract >"$tmp/scan.log" 2>&1; then
        fail "legacy route self-test accepted a reference in $fixture"
      fi
      grep -Fq 'legacy route reference found' "$tmp/scan.log" ||
        fail "legacy route self-test failed for another reason in $fixture"
      : >"$tmp/$fixture"
    done
  done
)

docker_hub_guard_self_test() (
  set -euo pipefail
  local tmp
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  cp -a .github "$tmp/.github"
  mkdir -p "$tmp/deploy"
  cp -a deploy/teagram-web "$tmp/deploy/teagram-web"
  git -C "$tmp" init --quiet
  git -C "$tmp" add .github deploy

  run_contract() (
    cd "$tmp"
    unset DEPLOY_WORKFLOW PRIVATE_ARTIFACT_WORKFLOW REPOSITORY_CI_WORKFLOW DEPLOYMENT_STACK_WORKFLOW SKIP_PUBLICATION_CALL_GRAPH
    bash .github/scripts/test-deploy-workflow-contract.sh --contract-only
  )

  sed -i '1s/golang:1\.27\.2-alpine/golang:1.27.3-alpine/' "$tmp/deploy/teagram-web/Dockerfile"
  if run_contract >"$tmp/base-image-pin.log" 2>&1; then
    fail 'deployment image contract accepted a changed base image tag'
  fi
  grep -Fq 'deployment Dockerfile bases must use the pinned mirror.gcr.io images' "$tmp/base-image-pin.log" ||
    fail 'deployment base image pin self-test failed for another reason'

  git -C "$tmp" checkout -- deploy/teagram-web/Dockerfile
  printf '%s\n' '# docker.io reference must be rejected' >>"$tmp/.github/workflows/ci.yml"
  if run_contract >"$tmp/docker-hub-match.log" 2>&1; then
    fail 'Docker Hub guard accepted a reference in the CI workflow'
  fi
  grep -Fq 'CI, publication, and deployment paths must not contact Docker Hub' "$tmp/docker-hub-match.log" ||
    fail 'Docker Hub reference self-test failed for another reason'

  git -C "$tmp" checkout -- .github/workflows/ci.yml
  printf '%s\n' 'image: postgres:18' >>"$tmp/.github/workflows/ci.yml"
  if run_contract >"$tmp/docker-hub-unqualified.log" 2>&1; then
    fail 'Docker Hub guard accepted an unqualified image reference'
  fi
  grep -Fq 'CI, publication, and deployment paths must not contact Docker Hub' "$tmp/docker-hub-unqualified.log" ||
    fail 'unqualified image self-test failed for another reason'

  git -C "$tmp" checkout -- .github/workflows/ci.yml
  printf '%s\n' 'IMAGE_REF: teagram-web:ci' >>"$tmp/.github/workflows/ci.yml"
  if run_contract >"$tmp/docker-hub-image-ref.log" 2>&1; then
    fail 'Docker Hub guard accepted an unqualified IMAGE_REF'
  fi
  grep -Fq 'CI, publication, and deployment paths must not contact Docker Hub' "$tmp/docker-hub-image-ref.log" ||
    fail 'unqualified IMAGE_REF self-test failed for another reason'

  git -C "$tmp" checkout -- .github/workflows/ci.yml
  rm -f "$tmp/.github/workflows/private-artifact.yml"
  if run_contract >"$tmp/docker-hub-missing.log" 2>&1; then
    fail 'Docker Hub guard accepted a missing workflow input'
  fi
  grep -Fq 'Docker Hub scan could not read its inputs' "$tmp/docker-hub-missing.log" ||
    fail 'missing Docker Hub scan input self-test failed for another reason'
)

check_contract() {
  local expected_base_images actual_base_images expected_k3s_image postgres_image manifest_k3s_image deploy_k3s_image
  local expected_fixture_postgres_image expected_fixture_atlas_image fixture_postgres_image fixture_atlas_image
  local fixture_pull_run fixture_failure_test_run k3d_cluster_script docker_hub_status

  expected_base_images=$'mirror.gcr.io/library/golang:1.27.2-alpine@sha256:f92b6ef800e499660581efdabdf25d9d817a9d124eaf900924f0504e7e27e12d\nmirror.gcr.io/library/node:24.18.0-alpine@sha256:a0b9bf06e4e6193cf7a0f58816cc935ff8c2a908f81e6f1a95432d679c54fbfd\nmirror.gcr.io/library/nginx:stable-alpine3.20@sha256:1eadbb07820339e8bbfed18c771691970baee292ec4ab2558f1453d26153e22d'
  actual_base_images="$(sed -n 's/^FROM \([^[:space:]]*\).*/\1/p' deploy/teagram-web/Dockerfile)"
  [[ "$actual_base_images" == "$expected_base_images" ]] ||
    fail 'deployment Dockerfile bases must use the pinned mirror.gcr.io images'

  postgres_image="$(publication_query "$repository_ci_workflow" '.jobs.test-web-custom-server.services.postgres.image')"
  [[ "$postgres_image" == 'mirror.gcr.io/library/postgres:18-alpine@sha256:5a7b763f3942d5a6fb42d1d966db8b86de69dfb6ebe7a95670231bc110622a9d' ]] ||
    fail 'the CI postgres service must use its pinned mirror.gcr.io image'

  expected_k3s_image='mirror.gcr.io/rancher/k3s:v1.37.1-k3s1@sha256:8d298cb81ca94e875d31e804e5aa10b56355d1d7d95d7e1ef8a8d9239f15ada0'
  manifest_k3s_image="$(publication_query "$repository_ci_workflow" '.jobs.check-k8s-manifests.env.K3S_IMAGE')"
  deploy_k3s_image="$(publication_query "$repository_ci_workflow" '.jobs.test-k8s-deploy.env.K3S_IMAGE')"
  [[ "$manifest_k3s_image" == "$expected_k3s_image" && "$deploy_k3s_image" == "$expected_k3s_image" ]] ||
    fail 'both Kubernetes CI jobs must use the pinned mirror.gcr.io k3s image'

  k3d_cluster_script=.github/scripts/start-k3d-cluster.sh
  grep --fixed-strings --quiet -- "--k3s-arg '--system-default-registry=mirror.gcr.io@server:*'" "$k3d_cluster_script" ||
    fail 'both Kubernetes CI jobs must set the mirror.gcr.io system default registry'
  grep --fixed-strings --quiet -- '[[ "$pause_image" == mirror.gcr.io/* ]]' "$k3d_cluster_script" ||
    fail 'Kubernetes CI must verify the k3s pause image source'
  grep --fixed-strings --quiet -- '[[ "$coredns_image" == mirror.gcr.io/* ]]' "$k3d_cluster_script" ||
    fail 'Kubernetes CI must verify the CoreDNS image source'

  expected_fixture_postgres_image='mirror.gcr.io/library/postgres:18-alpine@sha256:5a7b763f3942d5a6fb42d1d966db8b86de69dfb6ebe7a95670231bc110622a9d'
  expected_fixture_atlas_image='mirror.gcr.io/arigaio/atlas:1.3.0-alpine@sha256:bb21d31eaf260e43513a35b87be575cecf8ab556795aa8c039e7bb3b43bdd3fe'
  fixture_postgres_image="$(publication_query "$real_client_browser_flow_workflow" '.jobs.real-client-browser-flow.env.REAL_CLIENT_POSTGRES_IMAGE')"
  fixture_atlas_image="$(publication_query "$real_client_browser_flow_workflow" '.jobs.real-client-browser-flow.env.REAL_CLIENT_ATLAS_IMAGE')"
  [[ "$fixture_postgres_image" == "$expected_fixture_postgres_image" && "$fixture_atlas_image" == "$expected_fixture_atlas_image" ]] ||
    fail 'real-client fixture images must use their pinned mirror.gcr.io digests'
  fixture_pull_run="$(publication_query "$real_client_browser_flow_workflow" '[.jobs.real-client-browser-flow.steps[] | select(.name == "Pull fixture base images") | .run][0]')"
  [[ "$fixture_pull_run" == *'--image "$REAL_CLIENT_POSTGRES_IMAGE"'* &&
    "$fixture_pull_run" == *'--image "$REAL_CLIENT_ATLAS_IMAGE"'* &&
    "$fixture_pull_run" == *'docker tag "$postgres_image_id" "${REAL_CLIENT_POSTGRES_IMAGE%@*}"'* &&
    "$fixture_pull_run" == *'docker tag "$atlas_image_id" "${REAL_CLIENT_ATLAS_IMAGE%@*}"'* ]] ||
    fail 'real-client fixture images must be pulled by digest and tagged for local use'
  fixture_failure_test_run="$(publication_query "$real_client_browser_flow_workflow" '[.jobs.real-client-browser-flow.steps[] | select(.name == "Verify fixture mirror failure is fatal") | .run][0]')"
  [[ "$fixture_failure_test_run" == *'test-real-client-browser-flow-images.sh'* &&
    "$fixture_failure_test_run" == *'$REAL_CLIENT_POSTGRES_IMAGE'* &&
    "$fixture_failure_test_run" == *'$REAL_CLIENT_ATLAS_IMAGE'* ]] ||
    fail 'real-client fixture must test that mirror failures do not fall back'

  [[ "$(publication_query "$deployment_stack_workflow" '[.jobs.build-web-image.steps[] | select(.name == "Build deployment image") | .env.IMAGE_REF][0]')" == 'localhost:5000/teagram-web:ci' ]] ||
    fail 'deployment stack image builds must use a local registry-qualified reference'

  docker_hub_status=0
  grep -r -n -i -E \
    'docker\.io|registry-1\.docker\.io|auth\.docker\.io|^[[:space:]]*FROM[[:space:]]+(--platform=[^[:space:]]+[[:space:]]+)?([^/[:space:]]+([[:space:]]|$)|[^/.:[:space:]]+/)|^[[:space:]]*([[:alnum:]_-]+_)?image:[[:space:]]*([^/[:space:]]+([[:space:]]|$)|[^/.:[:space:]]+/)|^[[:space:]]*IMAGE_REF:[[:space:]]*([^/[:space:]]+([[:space:]]|$)|[^/.:[:space:]]+/)|^[[:space:]]*image_ref=.*\$\{IMAGE_REF:-([^/[:space:]]+([[:space:]]|["}]|$)|[^./:[:space:]]+/[^/[:space:]]+)' \
    "$repository_ci_workflow" "$private_artifact_workflow" "$deployment_stack_workflow" \
    "$real_client_browser_flow_workflow" .github/scripts/test-private-artifact-image.sh \
    "$workflow" deploy/teagram-web || docker_hub_status=$?
  case "$docker_hub_status" in
    0) fail 'CI, publication, and deployment paths must not contact Docker Hub' ;;
    1) ;;
    *) fail 'Docker Hub scan could not read its inputs' ;;
  esac

  [[ "$(publication_query "$private_artifact_workflow" '[.jobs.check-private-artifact.steps[] | select(.name == "Build and publisher-verify the reviewed web image") | .env.IMAGE_REF][0]')" == 'localhost:5000/teagram-web:private-artifact-check' ]] ||
    fail 'private artifact image checks must use a local registry-qualified reference'
  grep --fixed-strings --quiet -- 'image_ref="${IMAGE_REF:-localhost:5000/teagram-web:private-artifact-check}"' .github/scripts/test-private-artifact-image.sh ||
    fail 'private artifact image script default must use a local registry-qualified reference'

  check_legacy_route_references
  check_legacy_deploy_identity_references
  if [[ "${SKIP_PUBLICATION_CALL_GRAPH:-false}" != true ]]; then
    check_publication_call_graph
  fi

  [[ "$(query '.on | keys | sort | join(",")')" == 'workflow_dispatch,workflow_run' ]] ||
    fail 'triggers must be exactly workflow_run and workflow_dispatch'
  [[ "$(query '.on.workflow_dispatch.inputs | keys | join(",")')" == issue ]] ||
    fail 'workflow_dispatch must take only the optional issue input'
  [[ "$(query '.on.workflow_dispatch.inputs.issue.description')" == "$expected_issue_description" ]] ||
    fail 'the issue input description must explain optional reporting'
  [[ "$(query '.on.workflow_dispatch.inputs.issue.required')" == false ]] ||
    fail 'the issue input must be optional'
  [[ "$(query '.on.workflow_dispatch.inputs.issue.type')" == string ]] ||
    fail 'the issue input must be a string'
  [[ -z "$(query '.on.workflow_dispatch.inputs.issue.default')" ]] ||
    fail 'the issue input must default to empty'
  [[ "$(query '."run-name"')" == "$expected_run_name" ]] ||
    fail 'run names must include only non-empty issue keys'
  [[ "$(query '.on.workflow_run.workflows | join(",")')" == 'Private MTProto Artifact Publication' ]] ||
    fail 'workflow_run must follow only private artifact publications'
  [[ "$(query '.on.workflow_run.types | join(",")')" == completed ]] ||
    fail 'workflow_run must fire only on completion'
  [[ "$(query '.on.workflow_run.branches | join(",")')" == master ]] ||
    fail 'workflow_run must be limited to master'
  [[ "$(query '.permissions | to_entries | map(.key + "=" + .value) | sort | join(",")')" == 'actions=read,contents=read' ]] ||
    fail 'workflow permissions must be read-only actions and contents'
  [[ "$(query '.jobs | keys | sort | join(",")')" == 'build-pages-site,check-published-image-pin,deploy-pages,deploy-web' ]] ||
    fail 'workflow must define image-pin resolution, fallback deployment, Pages artifact build, and Pages publication jobs'
  [[ "$(query '.jobs.check-published-image-pin.if')" == "$expected_if" ]] ||
    fail 'image-pin resolution must run only for master dispatches or successful push publications'
  [[ "$(query '.jobs.deploy-web.needs')" == check-published-image-pin ]] ||
    fail 'deployment must wait for image-pin resolution'
  [[ "$(query '.jobs.deploy-web.if')" == "$expected_deploy_if" ]] ||
    fail 'deployment must skip before concurrency when no image pin exists'
  [[ "$(query '.jobs.check-published-image-pin.outputs.skip')" == '${{ steps.target.outputs.skip }}' ]] ||
    fail 'image-pin resolution must expose its skip result'
  [[ "$(query '.jobs.check-published-image-pin.outputs.sha')" == '${{ steps.target.outputs.sha }}' ]] ||
    fail 'image-pin resolution must expose its source SHA'
  [[ "$(query '.jobs.check-published-image-pin.outputs.run_id')" == '${{ steps.target.outputs.run_id }}' ]] ||
    fail 'image-pin resolution must expose its publication run'
  [[ "$(query '.jobs.check-published-image-pin.outputs.artifact_name')" == '${{ steps.target.outputs.artifact_name }}' ]] ||
    fail 'image-pin resolution must expose its artifact name'
  [[ "$(query '.jobs.check-published-image-pin.outputs.image_digest')" == '${{ steps.target.outputs.image_digest }}' ]] ||
    fail 'image-pin resolution must expose its image digest'
  [[ "$(query '.jobs.check-published-image-pin.outputs.origin')" == '${{ steps.target.outputs.origin }}' ]] ||
    fail 'image-pin resolution must expose the selected origin'
  [[ "$(query '.jobs.check-published-image-pin.outputs.attempt')" == '${{ steps.target.outputs.attempt }}' ]] ||
    fail 'image-pin resolution must expose the workflow attempt that selected the pin'
  [[ "$(query '.concurrency.group')" == "$expected_concurrency_group" &&
    "$(query '.concurrency."cancel-in-progress"')" == false ]] ||
    fail 'only eligible deployments may share the origin serialization group'
  local valid_publication_group failed_publication_group
  deployment_group_for() {
    local event_name="$1" ref="$2" conclusion="$3" workflow_event="$4" run_id="$5" attempt="$6"
    if [[ ( "$event_name" == workflow_dispatch && "$ref" == refs/heads/master ) ||
      ( "$event_name" == workflow_run && "$conclusion" == success && "$workflow_event" == push ) ]]; then
      printf 'deploy-teagram-web\n'
    else
      printf 'deploy-teagram-web-ineligible-%s-%s\n' "$run_id" "$attempt"
    fi
  }
  valid_publication_group="$(deployment_group_for workflow_run refs/heads/master success push 9000 1)"
  failed_publication_group="$(deployment_group_for workflow_run refs/heads/master failure push 9001 1)"
  [[ "$valid_publication_group" == deploy-teagram-web &&
    "$failed_publication_group" != "$valid_publication_group" &&
    "$failed_publication_group" != "$(deployment_group_for workflow_run refs/heads/master failure push 9002 1)" ]] ||
    fail 'a failed publication must not replace a queued valid deployment'
  [[ "$(query '.jobs.check-published-image-pin.concurrency // {} | length')" == 0 ]] ||
    fail 'image-pin resolution must not define a separate concurrency group'
  [[ "$(query '.jobs.deploy-web.concurrency // {} | length')" == 0 &&
    "$(query '.jobs.build-pages-site.concurrency // {} | length')" == 0 &&
    "$(query '.jobs.deploy-pages.concurrency // {} | length')" == 0 ]] ||
    fail 'origin deployment jobs must share workflow-level serialization'
  [[ "$(query '.jobs.deploy-web.environment')" == k3s-prod ]] ||
    fail 'deployment must use the k3s-prod environment'
  [[ "$(query '.jobs.build-pages-site.name')" == 'build: pages-site' &&
    "$(query '.jobs.build-pages-site.needs | sort | join(",")')" == 'check-published-image-pin,deploy-web' &&
    "$(query '.jobs.build-pages-site.if')" == "$expected_deploy_if" &&
    "$(query '.jobs.deploy-pages.needs | sort | join(",")')" == 'build-pages-site,check-published-image-pin,deploy-web' &&
    "$(query '.jobs.deploy-pages.if')" == "$expected_deploy_if" ]] ||
    fail 'Pages artifact build must follow the selected pin and fallback, and Pages deployment must wait for that artifact'
  [[ "$(query '.jobs.deploy-web.outputs.sha')" == '${{ steps.refresh.outputs.sha }}' &&
    "$(query '.jobs.deploy-web.outputs.run_id')" == '${{ steps.refresh.outputs.run_id }}' &&
    "$(query '.jobs.deploy-web.outputs.artifact_name')" == '${{ steps.refresh.outputs.artifact_name }}' &&
    "$(query '.jobs.deploy-web.outputs.image_digest')" == '${{ steps.refresh.outputs.image_digest }}' &&
    "$(query '.jobs.deploy-web.outputs.attempt')" == '${{ steps.deploy.outputs.attempt }}' ]] ||
    fail 'the fallback deployment must expose its refreshed image pin and verification attempt to Pages'
  local deploy_attempt_guard_run deploy_attempt_guard_index
  deploy_attempt_guard_run="$(query '[.jobs.deploy-web.steps[] | select(.name == "Require a current-attempt image pin before production deploy") | .run][0]')"
  deploy_attempt_guard_index="$(query '.jobs.deploy-web.steps | to_entries | .[] | select(.value.name == "Require a current-attempt image pin before production deploy") | .key')"
  [[ "$deploy_attempt_guard_run" == *'"$PIN_ATTEMPT" == "$GITHUB_RUN_ATTEMPT"'* &&
    "$deploy_attempt_guard_run" == *'dispatch a fresh Deploy run on master'* &&
    "$deploy_attempt_guard_index" == 0 ]] ||
    fail 'the production deploy must reject a stale pin selection as its first step'
  if PIN_ATTEMPT=1 GITHUB_RUN_ATTEMPT=2 WEB_ORIGIN=pages \
    bash -c "$deploy_attempt_guard_run" >/dev/null 2>&1; then
    fail 'production deploy accepted the previous attempt pin and origin setting'
  fi
  PIN_ATTEMPT=2 GITHUB_RUN_ATTEMPT=2 WEB_ORIGIN=k3s \
    bash -c "$deploy_attempt_guard_run" >/dev/null ||
    fail 'production deploy rejected a current-attempt pin and origin setting'
  [[ "$(query '.jobs.deploy-pages.environment.name')" == github-pages ]] ||
    fail 'Pages publication must use the github-pages environment'
  [[ "$(query '.jobs.deploy-pages.permissions | to_entries | map(.key + "=" + .value) | sort | join(",")')" == 'actions=read,contents=read,id-token=write,pages=write' ]] ||
    fail 'only the Pages job may request the Pages deployment and OIDC permissions'
  [[ "$(query '.jobs.build-pages-site.permissions | to_entries | map(.key + "=" + .value) | sort | join(",")')" == 'actions=read,contents=read,pages=read' ]] ||
    fail 'Pages artifact preparation must use read-only Pages and Actions permissions'
  [[ "$(query '[.jobs[] | select(.permissions.pages == "write")] | length')" == 1 &&
    "$(query '[.jobs[] | select(.permissions."id-token" == "write")] | length')" == 1 ]] ||
    fail 'Pages write and OIDC permissions must be scoped to the Pages job'
  if grep -Eiq 'k3s-prod|K3S_|tailscale|kubeconfig' <<<"$(query '.jobs.deploy-pages | tostring')"; then
    fail 'the Pages job must not access k3s environments, credentials, or tailnet configuration'
  fi
  [[ "$(query '.jobs.check-published-image-pin.environment // ""')" == '' ]] ||
    fail 'image-pin resolution must not request production secrets'
  [[ "$(query '.jobs.deploy-web.permissions.actions')" == read &&
    "$(query '.jobs.deploy-web.permissions.contents')" == read ]] ||
    fail 'production workflow token permissions must remain read-only'
  [[ "$(query '.jobs.deploy-web.permissions | to_entries | map(select(.value != "read")) | length')" == 0 ]] ||
    fail 'production deployment must not request write token permissions'

  local checkout_count download_count uses selected_source_ref selected_source_path
  checkout_count="$(query '[.jobs.deploy-web.steps[] | select(.uses // "" | test("^actions/checkout@"))] | length')"
  [[ "$checkout_count" == 2 ]] || fail 'deployment must check out both the workflow scripts and selected rendering source'
  [[ "$(query '[.jobs.deploy-web.steps[] | select(.name == "Check out the deployment workflow revision") | .with.ref][0]')" == '${{ github.workflow_sha }}' ]] ||
    fail 'deployment scripts must come from the workflow revision that contains their verifier'
  selected_source_ref="$(query '[.jobs.deploy-web.steps[] | select(.name == "Check out selected source for deployment rendering") | .with.ref][0]')"
  selected_source_path="$(query '[.jobs.deploy-web.steps[] | select(.name == "Check out selected source for deployment rendering") | .with.path][0]')"
  [[ "$selected_source_ref" == '${{ steps.refresh.outputs.sha }}' && "$selected_source_path" == selected-source ]] ||
    fail 'deployment rendering must check out the selected publication source into its own path'
  [[ "$(query '[.jobs.deploy-web.steps[1].id][0]')" == refresh ]] ||
    fail 'deployment must refresh its target after the current-attempt guard and concurrency slot'
  download_count="$(query '[.jobs.deploy-web.steps[] | select((.uses // "" | test("^actions/download-artifact@")) and .with.name == "${{ steps.refresh.outputs.artifact_name }}" and .with."run-id" == "${{ steps.refresh.outputs.run_id }}" and .with."github-token" == "${{ github.token }}")] | length')"
  [[ "$download_count" == 1 ]] || fail 'image pin download must use the refreshed artifact name, run, and token'
  [[ "$(query '[.jobs.deploy-web.steps[] | select(.name == "Verify the selected source commit and image pin") | .env.DEPLOY_SHA][0]')" == '${{ steps.refresh.outputs.sha }}' ]] ||
    fail 'image pin verification must use the refreshed source SHA'
  [[ "$(query '[.jobs.deploy-web.steps[] | select(.name == "Verify the selected source commit and image pin") | .env.IMAGE_DIGEST][0]')" == '${{ steps.refresh.outputs.image_digest }}' ]] ||
    fail 'image pin verification must use the refreshed image digest'
  [[ "$(query '[.jobs.deploy-web.steps[] | select(.name == "Install the deploy kubeconfig")] | length')" == 1 &&
    "$(query '[.jobs.deploy-web.steps[] | select(.name == "Install the deploy kubeconfig") | .id][0]')" == kubeconfig &&
    "$(query '[.jobs.deploy-web.steps[] | select(.name == "Install the deploy kubeconfig") | .env.KUBECONFIG_CONTENT][0]')" == '${{ secrets.K3S_WEB_KUBECONFIG }}' ]] ||
    fail 'production must validate the dedicated web kubeconfig secret and expose its API host'
  [[ "$(query '[.jobs.deploy-web.steps[] | select(.name == "Join the tailnet")] | length')" == 1 &&
    "$(query '[.jobs.deploy-web.steps[] | select(.name == "Join the tailnet") | .uses][0]')" == 'tailscale/github-action@d1b6cd204f8dceda5b3eaad7f1f767be390056cd' &&
    "$(query '[.jobs.deploy-web.steps[] | select(.name == "Join the tailnet") | .with."oauth-client-id"][0]')" == '${{ secrets.K3S_TS_OAUTH_CLIENT_ID }}' &&
    "$(query '[.jobs.deploy-web.steps[] | select(.name == "Join the tailnet") | .with."oauth-secret"][0]')" == '${{ secrets.K3S_TS_OAUTH_SECRET }}' &&
    "$(query '[.jobs.deploy-web.steps[] | select(.name == "Join the tailnet") | .with.tags][0]')" == 'tag:k3s-deploy' &&
    "$(query '[.jobs.deploy-web.steps[] | select(.name == "Join the tailnet") | .with.ping][0]')" == '${{ steps.kubeconfig.outputs.api_host }}' ]] ||
    fail 'tailnet join must use the k3s deploy client and ping the validated API host'
  [[ "$(query '[.jobs.deploy-web.steps[] | select(.name == "Verify deploy kubeconfig identity and permissions")] | length')" == 1 ]] ||
    fail 'production must verify the least-privilege web kubeconfig identity before deployment'
  local identity_guard_run
  identity_guard_run="$(query '[.jobs.deploy-web.steps[] | select(.name == "Verify deploy kubeconfig identity and permissions") | .run][0]')"
  [[ "$identity_guard_run" == *'kubectl auth whoami'* &&
    "$identity_guard_run" == *'system:serviceaccount:teagram:teagram-web-deployer'* &&
    "$identity_guard_run" == *'kubectl auth can-i get secrets -n teagram'* &&
    "$identity_guard_run" == *'kubectl auth can-i get secrets -n web-failover'* &&
    "$identity_guard_run" == *'kubectl auth can-i get secrets/web-failover-token -n web-failover'* &&
    "$identity_guard_run" == *'kubectl auth can-i create pods -n teagram'* &&
    "$identity_guard_run" == *'kubectl auth can-i create pods -n web-failover'* &&
    "$identity_guard_run" == *'if [[ "$WEB_ORIGIN" == pages ]]'* &&
    "$identity_guard_run" == *'kubectl auth can-i get services/teagram-web:http --subresource=proxy -n teagram'* &&
    "$identity_guard_run" == *'kubectl auth can-i get pods -n teagram'* &&
    "$identity_guard_run" == *'kubectl auth can-i create pods --subresource=portforward -n teagram'* ]] ||
    fail 'production must run the complete deploy identity and permission guard from the workflow revision'
  local kubeconfig_index tailnet_index identity_guard_index deploy_index step_name
  kubeconfig_index="$(query '.jobs.deploy-web.steps | to_entries | .[] | select(.value.name == "Install the deploy kubeconfig") | .key')"
  tailnet_index="$(query '.jobs.deploy-web.steps | to_entries | .[] | select(.value.name == "Join the tailnet") | .key')"
  identity_guard_index="$(query '.jobs.deploy-web.steps | to_entries | .[] | select(.value.name == "Verify deploy kubeconfig identity and permissions") | .key')"
  deploy_index="$(query '.jobs.deploy-web.steps | to_entries | .[] | select(.value.name == "Deploy, verify the selected route, and roll back on failure") | .key')"
  [[ "$kubeconfig_index" =~ ^[0-9]+$ && "$tailnet_index" =~ ^[0-9]+$ &&
    "$identity_guard_index" =~ ^[0-9]+$ && "$deploy_index" =~ ^[0-9]+$ ]] ||
    fail 'deployment step indices must be present'
  (( kubeconfig_index < tailnet_index && tailnet_index < identity_guard_index && identity_guard_index < deploy_index )) ||
    fail 'the deploy kubeconfig identity guard must run before the first cluster write'
  for step_name in 'Install the deploy kubeconfig' 'Join the tailnet' 'Verify deploy kubeconfig identity and permissions' 'Deploy, verify the selected route, and roll back on failure'; do
    [[ "$(STEP_NAME="$step_name" query '[.jobs.deploy-web.steps[] | select(.name == strenv(STEP_NAME)) | has("if")][0]')" == false &&
      "$(STEP_NAME="$step_name" query '[.jobs.deploy-web.steps[] | select(.name == strenv(STEP_NAME)) | ."continue-on-error" // false][0]')" == false ]] ||
      fail "$step_name must stop on earlier failure"
  done
  [[ "$(query '[.jobs.deploy-web.steps[] | select(.name == "Remove the deploy kubeconfig") | .if][0]')" == '${{ always() }}' ]] ||
    fail 'the deploy kubeconfig must be removed after every deployment attempt'

  [[ "$(query '[.jobs.deploy-web.steps[] | select(.name == "Check out the deployment workflow revision") | .with.ref][0]')" == '${{ github.workflow_sha }}' ]] ||
    fail 'production deploy scripts must come from the workflow revision, not the selected publication source'
  [[ "$(query '[.jobs.build-pages-site.steps[] | select(.name == "Check out the deployment workflow revision") | .with.ref][0]')" == '${{ github.workflow_sha }}' ]] ||
    fail 'Pages build scripts must come from the workflow revision, not the selected publication source'
  [[ "$(query '[.jobs.build-pages-site.steps[] | select(.uses // "" | test("^actions/checkout@"))] | length')" == 2 &&
    "$(query '[.jobs.build-pages-site.steps[] | select(.name == "Check out the selected publication source for the artifact audit") | .with.ref][0]')" == '${{ needs.deploy-web.outputs.sha }}' &&
    "$(query '[.jobs.build-pages-site.steps[] | select(.name == "Check out the selected publication source for the artifact audit") | .with.path][0]')" == 'selected-source' ]] ||
    fail 'Pages artifact audit must check out the selected publication source into a separate path'
  [[ "$(query '[.jobs.deploy-pages.steps[] | select(.name == "Check out the workflow revision for artifact lookup") | .with.ref][0]')" == '${{ github.workflow_sha }}' ]] ||
    fail 'Pages origin verification must retain the workflow revision that contains its verifier'
  [[ "$(query '[.jobs.deploy-pages.steps[] | select(.name == "Check out the selected source commit for origin verification")] | length')" == 0 ]] ||
    fail 'Pages origin verification must not replace its workflow checkout with an older publication source'

  local deploy_run asset_manifest_run asset_download_name render_run render_guard_run publisher_prefix target_run refresh_run
  deploy_run="$(query '[.jobs.deploy-web.steps[] | select(.name == "Deploy, verify the selected route, and roll back on failure") | .run][0]')"
  asset_manifest_run="$(query '[.jobs.deploy-web.steps[] | select(.name == "Build the selected web asset manifest") | .run][0]')"
  asset_download_name="$(query '[.jobs.deploy-web.steps[] | select(.name == "Download the published private web artifact") | .with.name][0]')"
  render_run="$(query '[.jobs.deploy-web.steps[] | select(.name == "Render the production web overlay") | .run][0]')"
  render_guard_run="$(query '[.jobs.deploy-web.steps[] | select(.name == "Verify selected source checkout") | .run][0]')"
  [[ "$render_run" == *'python3 "$GITHUB_WORKSPACE/selected-source/deploy/k8s/render.py"'* &&
    "$render_guard_run" == *'git -C "$source_directory" rev-parse HEAD'* &&
    "$render_guard_run" == *'"$actual_sha" == "$DEPLOY_SHA"'* ]] ||
    fail 'the production overlay must be rendered from the selected publication source after verifying its SHA'
  local selected_checkout_index render_guard_index render_index
  selected_checkout_index="$(query '.jobs.deploy-web.steps | to_entries | .[] | select(.value.name == "Check out selected source for deployment rendering") | .key')"
  render_guard_index="$(query '.jobs.deploy-web.steps | to_entries | .[] | select(.value.name == "Verify selected source checkout") | .key')"
  render_index="$(query '.jobs.deploy-web.steps | to_entries | .[] | select(.value.name == "Render the production web overlay") | .key')"
  [[ "$selected_checkout_index" =~ ^[0-9]+$ && "$render_guard_index" =~ ^[0-9]+$ && "$render_index" =~ ^[0-9]+$ ]] ||
    fail 'selected rendering source checkout and verification steps must be present'
  (( selected_checkout_index < render_guard_index && render_guard_index < render_index )) ||
    fail 'the selected rendering source must be checked and verified before rendering the deployment overlay'
  [[ "$deploy_run" == *'.github/scripts/deploy-k8s-web.sh'* ]] ||
    fail 'production must use the shared rollback-safe k3s deployment script'
  [[ "$(query '[.jobs.deploy-web.steps[] | select(.name == "Download the published private web artifact") | .uses][0]')" == \
      'actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093' &&
    "$asset_download_name" == 'private-mtproto-${{ steps.refresh.outputs.sha }}-${{ steps.pin.outputs.artifact_digest_hex }}' &&
    "$asset_manifest_run" == *'.github/scripts/deployment-assets.mjs manifest'* &&
    "$asset_manifest_run" == *'--dist "$RUNNER_TEMP/published-web-artifact"'* &&
    "$asset_manifest_run" == *'--commit "$DEPLOY_SHA"'* &&
    "$asset_manifest_run" == *'--artifact-digest "$ARTIFACT_DIGEST"'* &&
    "$(query '[.jobs.deploy-web.steps[] | select(.name == "Deploy, verify the selected route, and roll back on failure") | .env.EXPECTED_ASSET_MANIFEST_PATH][0]')" == \
      '${{ runner.temp }}/deployment-assets.json' ]] ||
    fail 'production must build its expected byte manifest from the selected published private artifact and pass it to the rollout smoke'
  grep -Fq 'node .github/scripts/smoke-k8s-web.mjs "$smoke_url" "$deploy_sha" "$artifact_digest" "$asset_manifest_path"' \
    .github/scripts/deploy-k8s-web.sh ||
    fail 'the rollout smoke must compare the selected artifact assets by byte hash'
  # shellcheck disable=SC2015 # all three greps must pass; any miss takes the fail branch
  grep -Fq 'asset_smoke_timeout_seconds=${ASSET_SMOKE_TIMEOUT_SECONDS:-600}' .github/scripts/deploy-k8s-web.sh &&
    grep -Fq '(( asset_smoke_timeout_seconds <= 600 ))' .github/scripts/deploy-k8s-web.sh &&
    grep -Fq 'timeout --kill-after=5s "${asset_smoke_timeout_seconds}s"' .github/scripts/deploy-k8s-web.sh ||
    fail 'the asset smoke must have a bounded deadline that leaves time for rollback'
  [[ "$(query '[.jobs.deploy-web.steps[] | select(.name == "Deploy, verify the selected route, and roll back on failure") | .env.REQUIRE_SINGLE_CLOUDFLARED][0]')" == true ]] ||
    fail 'production must require exactly one ready k3s tunnel connector'
  [[ "$(query '[.jobs.deploy-web.steps[] | select(.name == "Deploy, verify the selected route, and roll back on failure") | .env.WEB_ORIGIN][0]')" == '${{ needs.check-published-image-pin.outputs.origin }}' &&
    "$deploy_run" == *"smoke_url='http://127.0.0.1:18080/api/v1/namespaces/teagram/services/teagram-web:http/proxy/'"* &&
    "$deploy_run" == *'verify_route=fallback'* &&
    "$deploy_run" == *"smoke_url='https://web.teagram.io/'"* &&
    "$deploy_run" == *'verify_label=rollout'* ]] ||
    fail 'production smoke must verify the public origin in k3s mode and the API-proxied fallback in Pages mode'
  grep -Fq 'kubectl proxy --address 127.0.0.1 --port 18080 --accept-hosts' .github/scripts/deploy-k8s-web.sh ||
    fail 'Pages mode must serve the fallback through a loopback-only Kubernetes API proxy'
  grep -Fq '"${smoke_url%/}/healthz?deploy=$deploy_sha"' .github/scripts/deploy-k8s-web.sh ||
    fail 'Pages mode must probe the fallback service health route through the API proxy'

  local pages_build_attempt_guard_run pages_deploy_attempt_guard_run pages_settings_run pages_pull_run pages_audit_run pages_audit_guard_run pages_prepare_run pages_archive_run pages_verify_run
  local test_pages_sha=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
  local test_pages_digest=sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
  local test_pages_manifest='{"sourceCommit":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","artifactDigest":"sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","files":[{"path":"index.html"}]}'
  pages_build_attempt_guard_run="$(query '[.jobs.build-pages-site.steps[] | select(.name == "Require a current-attempt pin and fallback verification") | .run][0]')"
  pages_deploy_attempt_guard_run="$(query '[.jobs.deploy-pages.steps[] | select(.name == "Require a current-attempt pin, fallback, and Pages artifact") | .run][0]')"
  pages_settings_run="$(query '[.jobs.build-pages-site.steps[] | select(.name == "Verify Pages settings and deployment policy") | .run][0]')"
  pages_pull_run="$(query '[.jobs.build-pages-site.steps[] | select(.name == "Pull and extract the pinned image web root") | .run][0]')"
  pages_audit_run="$(query '[.jobs.build-pages-site.steps[] | select(.name == "Verify the pinned web root against the audited artifact") | .run][0]')"
  pages_audit_guard_run="$(query '[.jobs.build-pages-site.steps[] | select(.name == "Verify selected artifact-audit source checkout") | .run][0]')"
  pages_prepare_run="$(query '[.jobs.build-pages-site.steps[] | select(.name == "Prepare the Pages site from the pinned image") | .run][0]')"
  pages_archive_run="$(query '[.jobs.build-pages-site.steps[] | select(.name == "Verify hidden resources in the Pages archive") | .run][0]')"
  pages_verify_run="$(query '[.jobs.deploy-pages.steps[] | select(.name == "Verify the selected public origin") | .run][0]')"
  [[ "$pages_verify_run" == *'set -euo pipefail'* &&
    "$pages_verify_run" == *'.github/scripts/verify-pages-origin.mjs verify'* &&
    "$pages_verify_run" == *'bash .github/scripts/check-pages-origin-result.sh "$WEB_ORIGIN" "$DEPLOY_SHA"'* ]] ||
    fail 'Pages origin verification must pass its output through the tested result gate'
  [[ "$pages_build_attempt_guard_run" == *'"$PIN_ATTEMPT" == "$GITHUB_RUN_ATTEMPT"'* &&
    "$pages_build_attempt_guard_run" == *'"$FALLBACK_ATTEMPT" == "$GITHUB_RUN_ATTEMPT"'* &&
    "$pages_build_attempt_guard_run" == *'dispatch a fresh Deploy run on master'* ]] ||
    fail 'Pages artifact preparation must reject a stale pin or fallback attempt'
  if PIN_ATTEMPT=1 FALLBACK_ATTEMPT=1 GITHUB_RUN_ATTEMPT=2 \
    bash -c "$pages_build_attempt_guard_run" >/dev/null 2>&1; then
    fail 'Pages artifact preparation accepted pin and fallback outputs from a prior attempt'
  fi
  PIN_ATTEMPT=2 FALLBACK_ATTEMPT=2 GITHUB_RUN_ATTEMPT=2 \
    bash -c "$pages_build_attempt_guard_run" >/dev/null ||
    fail 'Pages artifact preparation rejected current-attempt pin and fallback outputs'
  [[ "$pages_deploy_attempt_guard_run" == *'"$PIN_ATTEMPT" == "$GITHUB_RUN_ATTEMPT"'* &&
    "$pages_deploy_attempt_guard_run" == *'"$FALLBACK_ATTEMPT" == "$GITHUB_RUN_ATTEMPT"'* &&
    "$pages_deploy_attempt_guard_run" == *'"$PAGES_ATTEMPT" == "$GITHUB_RUN_ATTEMPT"'* &&
    "$pages_deploy_attempt_guard_run" == *'[[ "$PAGES_ARTIFACT_ID" =~ ^[1-9][0-9]*$ ]]'* &&
    "$pages_deploy_attempt_guard_run" == *'the Pages upload did not return a valid artifact ID'* &&
    "$pages_deploy_attempt_guard_run" == *'dispatch a fresh Deploy run on master'* ]] ||
    fail 'Pages deployment must reject stale pin, fallback, artifact attempts, or a missing artifact ID'
  if PIN_ATTEMPT=2 FALLBACK_ATTEMPT=2 PAGES_ATTEMPT=1 PAGES_ARTIFACT_ID=123 GITHUB_RUN_ATTEMPT=2 \
    ASSET_MANIFEST="$test_pages_manifest" DEPLOY_SHA="$test_pages_sha" ARTIFACT_DIGEST="$test_pages_digest" \
    bash -c "$pages_deploy_attempt_guard_run" >/dev/null 2>&1; then
    fail 'Pages deployment accepted an artifact from a prior attempt'
  fi
  if PIN_ATTEMPT=2 FALLBACK_ATTEMPT=2 PAGES_ATTEMPT=2 PAGES_ARTIFACT_ID=not-an-id GITHUB_RUN_ATTEMPT=2 \
    ASSET_MANIFEST="$test_pages_manifest" DEPLOY_SHA="$test_pages_sha" ARTIFACT_DIGEST="$test_pages_digest" \
    bash -c "$pages_deploy_attempt_guard_run" >/dev/null 2>&1; then
    fail 'Pages deployment accepted an invalid artifact ID'
  fi
  PIN_ATTEMPT=2 FALLBACK_ATTEMPT=2 PAGES_ATTEMPT=2 PAGES_ARTIFACT_ID=123 GITHUB_RUN_ATTEMPT=2 \
    ASSET_MANIFEST="$test_pages_manifest" DEPLOY_SHA="$test_pages_sha" ARTIFACT_DIGEST="$test_pages_digest" \
    bash -c "$pages_deploy_attempt_guard_run" >/dev/null ||
    fail 'Pages deployment rejected current-attempt pin, fallback, and artifact outputs'
  [[ "$pages_settings_run" == *'refs/heads/master'* &&
    "$pages_settings_run" == *'.build_type == "workflow" and .cname == "web.teagram.io"'* &&
    "$pages_settings_run" == *'.deployment_branch_policy.custom_branch_policies == true'* &&
    "$pages_settings_run" == *'.branch_policies | length) == 1'* &&
    "$pages_settings_run" == *'.branch_policies[0].name == "master"'* ]] ||
    fail 'Pages must fail closed unless Actions publishing, the expected domain, and master-only deployment policy are configured'
  [[ "$pages_pull_run" == *'docker pull --platform linux/amd64'* &&
    "$pages_pull_run" == *'ghcr.io/teagramhq/teagram-web@sha256:$IMAGE_DIGEST'* &&
    "$pages_pull_run" == *'org.opencontainers.image.revision'* &&
    "$pages_pull_run" == *'com.teagram.private-artifact.digest'* &&
    "$pages_pull_run" == *'docker cp "$container_id:/usr/share/nginx/html/."'* ]] ||
    fail 'Pages must extract the web root from the selected audited image digest'
  [[ "$pages_audit_run" == *'"$GITHUB_WORKSPACE/selected-source/scripts/verify-deployment-artifact.mjs"'* &&
    "$pages_audit_run" == *'actual_digest'* &&
    "$pages_audit_run" == *'actual_digest" == "$ARTIFACT_DIGEST"'* &&
    "$pages_audit_guard_run" == *'git -C "$source_directory" rev-parse HEAD'* &&
    "$pages_audit_guard_run" == *'"$actual_sha" == "$DEPLOY_SHA"'* &&
    "$(query '[.jobs.build-pages-site.steps[] | select(.name == "Verify selected artifact-audit source checkout") | .env.DEPLOY_SHA][0]')" == '${{ needs.deploy-web.outputs.sha }}' ]] ||
    fail 'Pages must audit the image using the SHA-verified selected publication source and artifact digest'
  local pages_audit_checkout_index pages_audit_guard_index pages_audit_index
  pages_audit_checkout_index="$(query '.jobs.build-pages-site.steps | to_entries | .[] | select(.value.name == "Check out the selected publication source for the artifact audit") | .key')"
  pages_audit_guard_index="$(query '.jobs.build-pages-site.steps | to_entries | .[] | select(.value.name == "Verify selected artifact-audit source checkout") | .key')"
  pages_audit_index="$(query '.jobs.build-pages-site.steps | to_entries | .[] | select(.value.name == "Verify the pinned web root against the audited artifact") | .key')"
  [[ "$pages_audit_checkout_index" =~ ^[0-9]+$ && "$pages_audit_guard_index" =~ ^[0-9]+$ && "$pages_audit_index" =~ ^[0-9]+$ ]] ||
    fail 'the selected Pages audit source checkout, SHA guard, and audit steps must be present'
  (( pages_audit_checkout_index < pages_audit_guard_index && pages_audit_guard_index < pages_audit_index )) ||
    fail 'Pages must verify the selected audit source SHA before auditing the pinned web root'
  [[ "$pages_prepare_run" == *'.github/scripts/prepare-pages-site.mjs prepare'* &&
    "$pages_prepare_run" == *'--source "$RUNNER_TEMP/pages-image-html"'* &&
    "$pages_prepare_run" == *'--output "$RUNNER_TEMP/pages-site"'* &&
    "$pages_prepare_run" == *'--commit "$DEPLOY_SHA"'* ]] ||
    fail 'Pages must prepare the upload from the pinned image tree and source commit'
  [[ "$pages_archive_run" == *'find "$RUNNER_TEMP/pages-site/.well-known" -type f'* &&
    "$pages_archive_run" == *'tar -tf "$RUNNER_TEMP/artifact.tar"'* &&
    "$pages_archive_run" == *'comm -23 "$expected" "$archived"'* &&
    "$pages_archive_run" == *'./.well-known/teagram-web/source-commit.txt'* &&
    "$pages_archive_run" == *'./.well-known/teagram-web/version.txt'* &&
    "$pages_archive_run" == *'./.well-known/telegram-web/version.txt'* &&
    "$pages_archive_run" == *'./404.html'* &&
    "$pages_archive_run" == *'.github/scripts/deployment-assets.mjs manifest'* &&
    "$pages_archive_run" == *'--dist "$RUNNER_TEMP/pages-site"'* &&
    "$pages_archive_run" == *"printf 'asset_manifest='"* &&
    "$pages_archive_run" == *'} >> "$GITHUB_OUTPUT"'* ]] ||
    fail 'the Pages artifact contract must preserve allowed hidden resources, omit retired version paths, and include the app 404 page'
  [[ "$(query '[.jobs.build-pages-site.steps[] | select(.uses // "" | test("^actions/upload-pages-artifact@"))] | length')" == 1 &&
    "$(query '[.jobs.deploy-pages.steps[] | select(.uses // "" | test("^actions/upload-pages-artifact@"))] | length')" == 0 &&
    "$(query '[.jobs.build-pages-site.steps[] | select(.uses // "" | test("^actions/deploy-pages@"))] | length')" == 0 &&
    "$(query '[.jobs.deploy-pages.steps[] | select(.uses // "" | test("^actions/deploy-pages@"))] | length')" == 1 &&
    "$(query '[.jobs.deploy-pages.steps[] | select(.uses // "" | test("^actions/checkout@"))] | length')" == 1 &&
    "$(query '[.jobs.deploy-pages.steps[] | select(.name == "Check out the workflow revision for artifact lookup") | .uses][0]')" == "$(query '[.jobs.build-pages-site.steps[] | select(.name == "Check out the deployment workflow revision") | .uses][0]')" &&
    "$(query '[.jobs.deploy-pages.steps[] | select(.name == "Check out the workflow revision for artifact lookup") | .with.ref][0]')" == '${{ github.workflow_sha }}' &&
    "$(query '[.jobs.deploy-pages.steps[] | select(.name == "Check out the workflow revision for artifact lookup") | .with."fetch-depth"][0]')" == 1 &&
    "$(query '[.jobs.deploy-pages.steps[] | select(.name == "Check out the workflow revision for artifact lookup") | .with."persist-credentials"][0]')" == false &&
    "$pages_verify_run" == *'.github/scripts/verify-pages-origin.mjs verify'* &&
    "$pages_verify_run" == *'--origin "$WEB_ORIGIN"'* &&
    "$pages_verify_run" == *'--commit "$DEPLOY_SHA"'* &&
    "$pages_verify_run" == *'--asset-manifest "$RUNNER_TEMP/pages-asset-manifest.json"'* &&
    "$(query '.jobs.build-pages-site.outputs.asset_manifest')" == '${{ steps.archive.outputs.asset_manifest }}' &&
    "$(query '.jobs.build-pages-site.outputs.artifact_digest')" == '${{ steps.pin.outputs.artifact_digest }}' &&
    "$pages_deploy_attempt_guard_run" == *'.sourceCommit == $sha and .artifactDigest == $digest'* &&
    "$(query '[.jobs.deploy-pages.steps[] | select(.name == "Require a current-attempt pin, fallback, and Pages artifact") | .env.ARTIFACT_DIGEST][0]')" == \
      '${{ needs.build-pages-site.outputs.artifact_digest }}' ]] ||
    fail 'Pages must build and upload its artifact separately from deployment, retain the workflow revision for verification, then verify the selected public origin'
  [[ "$(query '[.jobs.build-pages-site.steps[] | select(.uses // "" | test("^actions/upload-pages-artifact@")) | .id][0]')" == pages_upload &&
    "$(query '.jobs.build-pages-site.outputs.artifact_id')" == '${{ steps.pages_upload.outputs.artifact_id }}' &&
    "$(query '[.jobs.deploy-pages.steps[] | select(.uses == "./.github/actions/wait-pages-artifact")] | length')" == 1 &&
    "$(query '[.jobs.deploy-pages.steps[] | select(.uses == "./.github/actions/wait-pages-artifact") | .with.artifact_id][0]')" == '${{ needs.build-pages-site.outputs.artifact_id }}' &&
    "$(query '[.jobs.deploy-pages.steps[] | select(.uses == "./.github/actions/wait-pages-artifact") | .with.artifact_name][0]')" == 'github-pages-${{ github.run_id }}-${{ github.run_attempt }}' &&
    "$(query '[.jobs.deploy-pages.steps[] | select(.name == "Require a current-attempt pin, fallback, and Pages artifact") | .env.PAGES_ARTIFACT_ID][0]')" == '${{ needs.build-pages-site.outputs.artifact_id }}' ]] ||
    fail 'Pages deployment must wait for the uploaded current-attempt artifact ID and name before deploying'
  local pages_settings_index pages_build_attempt_index pages_upload_index pages_archive_index pages_deploy_attempt_index pages_workflow_checkout_index pages_wait_artifact_index pages_deploy_index pages_verify_index
  pages_settings_index="$(query '.jobs.build-pages-site.steps | to_entries | .[] | select(.value.name == "Verify Pages settings and deployment policy") | .key')"
  pages_build_attempt_index="$(query '.jobs.build-pages-site.steps | to_entries | .[] | select(.value.name == "Require a current-attempt pin and fallback verification") | .key')"
  pages_upload_index="$(query '.jobs.build-pages-site.steps | to_entries | .[] | select(.value.uses | test("^actions/upload-pages-artifact@")) | .key')"
  pages_archive_index="$(query '.jobs.build-pages-site.steps | to_entries | .[] | select(.value.name == "Verify hidden resources in the Pages archive") | .key')"
  pages_deploy_attempt_index="$(query '.jobs.deploy-pages.steps | to_entries | .[] | select(.value.name == "Require a current-attempt pin, fallback, and Pages artifact") | .key')"
  pages_workflow_checkout_index="$(query '.jobs.deploy-pages.steps | to_entries | .[] | select(.value.name == "Check out the workflow revision for artifact lookup") | .key')"
  pages_wait_artifact_index="$(query '.jobs.deploy-pages.steps | to_entries | .[] | select(.value.uses == "./.github/actions/wait-pages-artifact") | .key')"
  pages_deploy_index="$(query '.jobs.deploy-pages.steps | to_entries | .[] | select(.value.name == "Deploy the Pages site") | .key')"
  pages_verify_index="$(query '.jobs.deploy-pages.steps | to_entries | .[] | select(.value.name == "Verify the selected public origin") | .key')"
  [[ "$pages_settings_index" =~ ^[0-9]+$ && "$pages_build_attempt_index" =~ ^[0-9]+$ && "$pages_upload_index" =~ ^[0-9]+$ &&
    "$pages_archive_index" =~ ^[0-9]+$ && "$pages_deploy_attempt_index" =~ ^[0-9]+$ &&
    "$pages_workflow_checkout_index" =~ ^[0-9]+$ &&
    "$pages_wait_artifact_index" =~ ^[0-9]+$ &&
    "$pages_deploy_index" =~ ^[0-9]+$ && "$pages_verify_index" =~ ^[0-9]+$ ]] ||
    fail 'Pages settings, upload, workflow checkout, artifact lookup, deployment, and origin verification steps must be present'
  (( pages_build_attempt_index < pages_settings_index && pages_settings_index < pages_upload_index &&
    pages_upload_index < pages_archive_index && pages_deploy_attempt_index < pages_workflow_checkout_index &&
    pages_workflow_checkout_index < pages_wait_artifact_index &&
    pages_wait_artifact_index < pages_deploy_index && pages_deploy_index < pages_verify_index )) ||
    fail 'current-attempt and Pages settings gates must precede upload, which must finish in a separate job before artifact lookup and deployment, then verify with the workflow revision'
  local pages_upload_name pages_deploy_artifact_name expected_pages_artifact_name
  expected_pages_artifact_name='github-pages-${{ github.run_id }}-${{ github.run_attempt }}'
  pages_upload_name="$(query '[.jobs.build-pages-site.steps[] | select(.uses // "" | test("^actions/upload-pages-artifact@")) | .with.name][0]')"
  pages_deploy_artifact_name="$(query '[.jobs.deploy-pages.steps[] | select(.name == "Deploy the Pages site") | .with.artifact_name][0]')"
  [[ "$pages_upload_name" == "$expected_pages_artifact_name" &&
    "$pages_deploy_artifact_name" == "$expected_pages_artifact_name" ]] ||
    fail 'Pages upload and deploy must use the same attempt-specific artifact name'
  [[ "$(query '.jobs.build-pages-site.outputs.attempt')" == '${{ steps.archive.outputs.attempt }}' &&
    "$(query '.jobs.deploy-pages.steps[] | select(.name == "Require a current-attempt pin, fallback, and Pages artifact") | .env.PAGES_ATTEMPT')" == '${{ needs.build-pages-site.outputs.attempt }}' ]] ||
    fail 'Pages deployment must accept only an artifact built and verified in the current attempt'
  publisher_prefix="$(publisher_pin_prefix)"
  target_run="$(query '.jobs.check-published-image-pin.steps[] | select(.id == "target") | .run')"
  refresh_run="$(query '.jobs.deploy-web.steps[] | select(.id == "refresh") | .run')"
  deploy_run="$(query '[.jobs.deploy-web.steps[] | select(.name == "Deploy, verify the selected route, and roll back on failure") | .run][0]')"
  [[ "$target_run" == *"printf 'attempt=%s\\n' \"\$GITHUB_RUN_ATTEMPT\""* &&
    "$deploy_run" == *"printf 'attempt=%s\\n' \"\$GITHUB_RUN_ATTEMPT\""* ]] ||
    fail 'Pages pin and fallback outputs must record the attempt that completed each verification'
  for resolver in "$target_run" "$refresh_run"; do
    [[ "$resolver" == *"pin_prefix='$publisher_prefix'"* &&
      "$resolver" == *'test("^" + $prefix'* &&
      "$resolver" == *' =~ ^${pin_prefix}'* ]] ||
      fail 'deploy pin lookup must use the literal prefix from the publisher artifact name'
  done
  if grep -Fq '${{' <<<"$(query '.jobs.deploy-web.steps[].run // ""')"; then
    fail 'run blocks must pass GitHub values through environment variables'
  fi
  if grep -Eiq '(^|[[:space:]])ssh[[:space:]]' <<<"$(query '.jobs.deploy-web.steps[].run // ""')"; then
    fail 'the k3s deployment must not use the legacy SSH deploy path'
  fi

  local uses
  while IFS= read -r uses; do
    [[ -n "$uses" ]] || continue
    [[ "$uses" == './.github/actions/wait-pages-artifact' ]] && continue
    [[ "$uses" =~ ^[^@]+@[0-9a-f]{40}$ ]] || fail "action not pinned to a commit SHA: $uses"
  done < <(query '.jobs[].steps[].uses // ""')
  check_kubeconfig_validation
  check_target_selection
}

self_test() {
  local tmp mutation
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' RETURN
  local mutations=(
    '.on.pull_request = {}'
    '.on.pull_request_target = {}'
    '.on.push = {"branches": ["master"]}'
    '.on.workflow_dispatch.inputs = {"sha":{"type":"string"}}'
    '.on.workflow_dispatch.inputs.issue.required = true'
    'del(."run-name")'
    'del(.on.workflow_run.branches)'
    '.on.workflow_run.branches = ["master", "dev"]'
    '.jobs.check-published-image-pin.if = "wrong"'
    '.jobs.deploy-web.if = "wrong"'
    'del(.jobs.deploy-web.needs)'
    '.jobs.deploy-web.environment = "staging"'
    '.concurrency.group = "wrong-deploy"'
    '.concurrency.group = "deploy-teagram-web"'
    '.concurrency."cancel-in-progress" = true'
    '.jobs.deploy-web.concurrency."cancel-in-progress" = true'
    '(.jobs.deploy-web.steps[] | select(.name == "Deploy, verify the selected route, and roll back on failure") | .env.REQUIRE_SINGLE_CLOUDFLARED) = false'
    '(.jobs.deploy-web.steps[] | select(.name == "Deploy, verify the selected route, and roll back on failure") | .env.WEB_ORIGIN) = "wrong"'
    'del(.jobs.build-pages-site)'
    '.jobs.build-pages-site.needs = ["check-published-image-pin"]'
    '.jobs.build-pages-site.permissions.pages = "write"'
    'del(.jobs.build-pages-site.steps[] | select(.uses | test("^actions/upload-pages-artifact@")))'
    'del(.jobs.build-pages-site.outputs.artifact_id)'
    'del(.jobs.deploy-pages)'
    'del(.jobs.deploy-pages.steps[] | select(.uses // "" | test("^actions/checkout@")))'
    'del(.jobs.deploy-pages.steps[] | select(.name == "Check out the workflow revision for artifact lookup"))'
    '(.jobs.build-pages-site.steps[] | select(.name == "Check out the deployment workflow revision") | .with.ref) = "${{ needs.deploy-web.outputs.sha }}"'
    'del(.jobs.deploy-pages.steps[] | select(.uses == "./.github/actions/wait-pages-artifact"))'
    '(.jobs.deploy-pages.steps[] | select(.uses == "./.github/actions/wait-pages-artifact") | .with.artifact_id) = "wrong"'
    '.jobs.deploy-pages.needs = ["check-published-image-pin"]'
    '.jobs.deploy-pages.environment.name = "production"'
    '.jobs.deploy-pages.permissions.pages = "read"'
    '.jobs.deploy-pages.permissions."id-token" = "read"'
    '(.jobs.build-pages-site.steps[] | select(.name == "Verify Pages settings and deployment policy") | .run) = "echo missing policy"'
    '(.jobs.deploy-pages.steps[] | select(.name == "Verify the selected public origin") | .run) = "echo missing origin verification"'
    '(.jobs.deploy-web.steps[] | select(.uses | test("^actions/checkout@")) | .with.ref) = "${{ github.event.workflow_run.head_sha }}"'
    '(.jobs.deploy-web.steps[] | select(.uses | test("^actions/download-artifact@")) | .with."run-id") = "${{ github.run_id }}"'
    'del(.jobs.deploy-web.steps[] | select(.name == "Install the deploy kubeconfig").env.KUBECONFIG_CONTENT)'
    '(.jobs.deploy-web.steps[] | select(.name == "Join the tailnet") | .with.tags) = "tag:wrong"'
    'del(.jobs.deploy-web.steps[] | select(.name == "Join the tailnet").with.ping)'
    '(.jobs.deploy-web.steps[] | select(.name == "Join the tailnet") | .with."oauth-secret") = "${{ secrets.OLD_SECRET }}"'
    '(.jobs.deploy-web.steps[] | select(.name == "Join the tailnet") | ."continue-on-error") = true'
    '(.jobs.deploy-web.steps[] | select(.name == "Verify deploy kubeconfig identity and permissions") | .if) = false'
    'del(.jobs.deploy-web.steps[] | select(.name == "Verify deploy kubeconfig identity and permissions"))'
    'del(.jobs.deploy-web.steps[] | select(.name == "Check out selected source for deployment rendering"))'
    '(.jobs.deploy-web.steps[] | select(.name == "Check out selected source for deployment rendering") | .with.ref) = "${{ github.workflow_sha }}"'
    '(.jobs.deploy-web.steps[] | select(.name == "Check out selected source for deployment rendering") | .with.path) = "wrong-source"'
    '(.jobs.deploy-web.steps[] | select(.name == "Render the production web overlay") | .run) |= sub("selected-source/deploy/k8s/render.py"; "deploy/k8s/render.py")'
    'del(.jobs.deploy-web.steps[] | select(.name == "Verify selected source checkout"))'
    'del(.jobs.build-pages-site.steps[] | select(.name == "Check out the selected publication source for the artifact audit"))'
    '(.jobs.build-pages-site.steps[] | select(.name == "Check out the selected publication source for the artifact audit") | .with.ref) = "${{ github.workflow_sha }}"'
    '(.jobs.build-pages-site.steps[] | select(.name == "Check out the selected publication source for the artifact audit") | .with.path) = "wrong-source"'
    '(.jobs.build-pages-site.steps[] | select(.name == "Verify the pinned web root against the audited artifact") | .run) |= sub("selected-source/scripts/verify-deployment-artifact.mjs"; "scripts/verify-deployment-artifact.mjs")'
    'del(.jobs.build-pages-site.steps[] | select(.name == "Verify selected artifact-audit source checkout"))'
    '(.jobs.deploy-web.steps[] | select(.name == "Deploy, verify the selected route, and roll back on failure") | .if) = "always()"'
    '.permissions.contents = "write"'
  )

  for mutation in "${mutations[@]}"; do
    yq "$mutation" "$workflow" >"$tmp/deploy.yml"
    if SKIP_PUBLICATION_CALL_GRAPH=true DEPLOY_WORKFLOW="$tmp/deploy.yml" bash "$0" --contract-only >/dev/null 2>&1; then
      printf 'contract accepted a broken workflow: %s\n' "$mutation" >&2
      exit 1
    fi
  done

  local guard_name forbidden_identity
  guard_name='Verify deploy kubeconfig identity and permissions'
  TEST_GUARD_NAME="$guard_name" yq \
    '(.jobs.deploy-web.steps) |= ([.[] | select(.name != strenv(TEST_GUARD_NAME))] + [.[] | select(.name == strenv(TEST_GUARD_NAME))])' \
    "$workflow" >"$tmp/deploy-after-write.yml"
  if SKIP_PUBLICATION_CALL_GRAPH=true DEPLOY_WORKFLOW="$tmp/deploy-after-write.yml" \
    bash "$0" --contract-only >"$tmp/deploy-after-write.out" 2>&1; then
    fail 'contract accepted a deploy identity guard moved after the first cluster write'
  fi
  grep -Fq 'before the first cluster write' "$tmp/deploy-after-write.out" ||
    fail 'moving the deploy identity guard must fail the cluster-write ordering check'

  forbidden_identity="${legacy_deploy_identity[0]}${legacy_deploy_identity[1]}"
  TEST_FORBIDDEN_IDENTITY="$forbidden_identity" yq \
    '(.jobs.deploy-web.steps[] | select(.name == "Verify deploy kubeconfig identity and permissions") | .run) = strenv(TEST_FORBIDDEN_IDENTITY)' \
    "$workflow" >"$tmp/deploy-legacy-identity.yml"
  if SKIP_PUBLICATION_CALL_GRAPH=true DEPLOY_WORKFLOW="$tmp/deploy-legacy-identity.yml" \
    bash "$0" --contract-only >"$tmp/deploy-legacy-identity.out" 2>&1; then
    fail 'contract accepted the legacy deploy identity in the workflow'
  fi
  grep -Fq 'legacy deploy identity reference found' "$tmp/deploy-legacy-identity.out" ||
    fail 'the legacy deploy identity mutation must fail the workflow and deploy script scan'

  local identity_scan_root
  identity_scan_root="$tmp/identity-scan"
  mkdir -p "$identity_scan_root/.github/workflows" "$identity_scan_root/.github/scripts" "$identity_scan_root/deploy"
  printf '%s\n' "$forbidden_identity" >"$identity_scan_root/.github/scripts/deploy.sh"
  if SKIP_PUBLICATION_CALL_GRAPH=true DEPLOY_IDENTITY_SCAN_ROOT="$identity_scan_root" \
    bash "$0" --contract-only >"$tmp/deploy-script-legacy-identity.out" 2>&1; then
    fail 'contract accepted the legacy deploy identity in a deploy script'
  fi
  grep -Fq 'legacy deploy identity reference found' "$tmp/deploy-script-legacy-identity.out" ||
    fail 'the legacy deploy identity fixture must fail the workflow and deploy script scan'
}

check_pages_origin_result_behavior() (
  set -euo pipefail
  local validator='.github/scripts/check-pages-origin-result.sh'
  local source_commit=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
  local routes_line='pages_origin_routes=verified count=4 ips=185.199.108.153:https,185.199.109.153:https,185.199.110.153:https,185.199.111.153:https'
  local pages_result="pages=verified sha=$source_commit"
  local rollout_result="rollout=verified sha=$source_commit"
  local output

  if printf '%s\n' "$rollout_result" | bash "$validator" pages "$source_commit" >/dev/null 2>&1; then
    fail 'Pages origin result gate accepted output without a routes line'
  fi
  if printf '%s\n' "$routes_line" | bash "$validator" pages "$source_commit" >/dev/null 2>&1; then
    fail 'Pages origin result gate accepted output without a result line'
  fi
  if printf '%s\n' "$routes_line" "$rollout_result" "$rollout_result" |
    bash "$validator" pages "$source_commit" >/dev/null 2>&1; then
    fail 'Pages origin result gate accepted duplicate result lines'
  fi
  if printf '%s\n' "$routes_line" "$pages_result" |
    bash "$validator" pages "$source_commit" >/dev/null 2>&1; then
    fail 'Pages origin result gate accepted a k3s result in Pages mode'
  fi

  output="$(printf '%s\n' "$routes_line" "$rollout_result" | bash "$validator" pages "$source_commit")" ||
    fail 'Pages origin result gate rejected one routes line and the matching Pages result'
  [[ "$output" == "$(printf '%s\n' "$routes_line" "$rollout_result")" ]] ||
    fail 'Pages origin result gate changed validated output'
  output="$(printf '%s\n' "$routes_line" "$pages_result" | bash "$validator" k3s "$source_commit")" ||
    fail 'Pages origin result gate rejected one routes line and the matching k3s result'
  [[ "$output" == "$(printf '%s\n' "$routes_line" "$pages_result")" ]] ||
    fail 'k3s origin result gate changed validated output'
)

check_failover_monitor_flags_behavior() (
  set -euo pipefail
  local tmp validator='.github/scripts/check-failover-monitor-flags.sh'
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  printf '%s\n' \
    '        - name: WRITES_ENABLED' '          value: "true"' \
    '        - name: FAILBACK_ENABLED' '          value: "true"' >"$tmp/enabled.yaml"
  printf '%s\n' \
    '        - name: WRITES_ENABLED' '          value: "false"' \
    '        - name: FAILBACK_ENABLED' '          value: "true"' >"$tmp/writes-off.yaml"
  printf '%s\n' \
    '        - name: WRITES_ENABLED' '          value: "true"' \
    '        - name: FAILBACK_ENABLED' '          value: "false"' >"$tmp/failback-off.yaml"

  bash "$validator" "$tmp/enabled.yaml" >/dev/null 2>&1 ||
    fail 'failover monitor flag check rejected a render with both flags true'
  if bash "$validator" "$tmp/writes-off.yaml" >/dev/null 2>&1; then
    fail 'failover monitor flag check accepted WRITES_ENABLED=false'
  fi
  if bash "$validator" "$tmp/failback-off.yaml" >/dev/null 2>&1; then
    fail 'failover monitor flag check accepted FAILBACK_ENABLED=false'
  fi
  if bash "$validator" "$tmp/missing.yaml" >/dev/null 2>"$tmp/missing.err"; then
    fail 'failover monitor flag check accepted an unreadable render'
  fi
  grep -Fq 'could not verify WRITES_ENABLED' "$tmp/missing.err" ||
    fail 'an unreadable render must be reported as unverifiable, not as a flag value'
)

check_contract
if [[ "${1:-}" != '--contract-only' ]]; then
  check_pages_origin_result_behavior
  check_failover_monitor_flags_behavior
  check_deploy_identity_guard_behavior
  legacy_route_self_test
  docker_hub_guard_self_test
  publication_call_graph_self_test
  self_test
  node --test .github/scripts/test-wait-pages-artifact.mjs
  printf 'deploy workflow contract holds\n'
fi
