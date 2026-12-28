import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterAll, describe, expect, it} from 'vitest';
import {
  assertAllowlistedDiagnostic,
  assertFixedComparisonValues,
  assertMasterTargetRef,
  COMPARISON_EXIT_CODES,
  diagnosticChildEnvironment,
  KEY_FILE_BLOB,
  REQUEST_SHA256,
  ATTESTATION_BLOB,
  validateRequestRunMetadata,
  verifyRequestArtifact
} from './private-artifact-target-comparison.mjs';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workflowPath = '.github/workflows/private-artifact-request.yml';
const repository = 'teagramhq/teagram-web';
const requestRunId = '37141749542';
const requestWorkflowCommit = '3ea229385f56f87d4b672423aee509f1ba3fc55b';
const diagnosticWorkflowCommit = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
  cwd: repositoryRoot,
  encoding: 'utf8'
}).trim();
const temporaryDirectories = [];

afterAll(() => {
  for(const directory of temporaryDirectories) {
    rmSync(directory, {recursive: true, force: true});
  }
});

function temporaryDirectory(prefix = 'private-artifact-comparison-') {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

function trustedMetadata(overrides = {}) {
  return {
    id: Number(requestRunId),
    event: 'repository_dispatch',
    path: workflowPath,
    name: 'Private MTProto Artifact Request',
    head_branch: 'master',
    head_repository: {full_name: repository},
    conclusion: 'success',
    head_sha: requestWorkflowCommit,
    ...overrides
  };
}

function validateTrustedRun(metadata = trustedMetadata(), id = requestRunId) {
  return validateRequestRunMetadata({
    metadata,
    requestRunId: id,
    repository,
    diagnosticWorkflowCommit,
    rootDirectory: repositoryRoot
  });
}

function requestArtifact(contents = '{"targetRef":"refs/heads/master"}\n') {
  const directory = temporaryDirectory();
  const artifactDirectory = join(directory, 'artifact');
  mkdirSync(artifactDirectory);
  writeFileSync(join(artifactDirectory, 'request.json'), contents);
  return {directory, artifactDirectory};
}

function validContext() {
  return {
    diagnosticWorkflowCommit,
    requestWorkflowCommit,
    sourceCommit: requestWorkflowCommit,
    requestRunId,
    requestSha256: REQUEST_SHA256,
    attestationBlob: ATTESTATION_BLOB,
    keyFileBlob: KEY_FILE_BLOB,
    targetRef: 'refs/heads/master'
  };
}

describe('private artifact target comparison', () => {
  it('accepts a successful trusted request run in diagnostic history', () => {
    expect(validateTrustedRun()).toEqual({
      requestRunId,
      requestWorkflowCommit,
      diagnosticWorkflowCommit
    });
  });

  it.each([
    ['non-numeric request run id', trustedMetadata(), '37141749542;echo unsafe'],
    ['run id mismatch', trustedMetadata({id: 1}), requestRunId],
    ['wrong event', trustedMetadata({event: 'workflow_dispatch'}), requestRunId],
    ['wrong workflow path', trustedMetadata({path: '.github/workflows/untrusted.yml'}), requestRunId],
    ['wrong workflow name', trustedMetadata({name: 'Untrusted Request'}), requestRunId],
    ['wrong head branch', trustedMetadata({head_branch: 'feature'}), requestRunId],
    ['wrong head repository', trustedMetadata({head_repository: {full_name: 'attacker/repo'}}), requestRunId],
    ['unsuccessful conclusion', trustedMetadata({conclusion: 'failure'}), requestRunId],
    ['invalid head SHA', trustedMetadata({head_sha: 'not-a-commit'}), requestRunId]
  ])('rejects %s before request download', (_label, metadata, id) => {
    expect(() => validateTrustedRun(metadata, id)).toThrow();
  });

  it('rejects request commits outside the diagnostic history', () => {
    expect(() => validateTrustedRun(trustedMetadata({head_sha: 'a'.repeat(40)}))).toThrow();
  });

  it('accepts the exact request artifact and resolves its source at the request commit', () => {
    const {artifactDirectory} = requestArtifact();
    const context = verifyRequestArtifact({
      requestRunContext: validateTrustedRun(),
      artifactDirectory,
      rootDirectory: repositoryRoot
    });

    expect(context).toEqual(validContext());
  });

  it('rejects an artifact with extra files', () => {
    const {artifactDirectory} = requestArtifact();
    writeFileSync(join(artifactDirectory, 'extra.txt'), 'untrusted');

    expect(() => verifyRequestArtifact({
      requestRunContext: validateTrustedRun(),
      artifactDirectory,
      rootDirectory: repositoryRoot
    })).toThrow(/request artifact is invalid/);
  });

  it('rejects a symlink in place of request.json', () => {
    const directory = temporaryDirectory();
    const artifactDirectory = join(directory, 'artifact');
    mkdirSync(artifactDirectory);
    writeFileSync(join(artifactDirectory, 'target.json'), '{"targetRef":"refs/heads/master"}\n');
    symlinkSync('target.json', join(artifactDirectory, 'request.json'));

    expect(() => verifyRequestArtifact({
      requestRunContext: validateTrustedRun(),
      artifactDirectory,
      rootDirectory: repositoryRoot
    })).toThrow(/request artifact is invalid/);
  });

  it('rejects request.json larger than 1 KiB', () => {
    const {artifactDirectory} = requestArtifact('x'.repeat(1025));

    expect(() => verifyRequestArtifact({
      requestRunContext: validateTrustedRun(),
      artifactDirectory,
      rootDirectory: repositoryRoot
    })).toThrow(/request artifact is invalid/);
  });

  it('checks the request hash before parsing request bytes', () => {
    const {artifactDirectory} = requestArtifact('{');

    expect(() => verifyRequestArtifact({
      requestRunContext: validateTrustedRun(),
      artifactDirectory,
      rootDirectory: repositoryRoot
    })).toThrow(/request hash does not match/);
  });

  it.each([
    ['request hash', {requestSha256: '0'.repeat(64)}],
    ['attestation blob', {attestationBlob: '0'.repeat(40)}],
    ['key file blob', {keyFileBlob: '0'.repeat(40)}]
  ])('rejects a mismatched %s literal', (_label, mismatch) => {
    expect(() => assertFixedComparisonValues({
      requestSha256: REQUEST_SHA256,
      attestationBlob: ATTESTATION_BLOB,
      keyFileBlob: KEY_FILE_BLOB,
      ...mismatch
    })).toThrow();
  });

  it('accepts only the master target ref', () => {
    expect(() => assertMasterTargetRef('refs/heads/master')).not.toThrow();
    expect(() => assertMasterTargetRef('refs/heads/feature')).toThrow();
  });

  it('passes only fixed provenance and runtime values to the diagnostic process', () => {
    const environment = diagnosticChildEnvironment({
      PATH: '/usr/bin',
      RUNNER_TEMP: '/runner/temp',
      ImageOS: 'ubuntu26',
      ImageVersion: '20260927.149.1',
      GH_TOKEN: 'canary-token',
      GITHUB_TOKEN: 'canary-token',
      ACTIONS_RUNTIME_TOKEN: 'canary-token',
      GITHUB_OUTPUT: '/runner/output',
      MTPROTO_PRIVATE_ENDPOINT: 'wss://canary.example.test/apiws'
    }, validContext());

    expect(environment).toEqual({
      GITHUB_SHA: diagnosticWorkflowCommit,
      PRIVATE_ARTIFACT_REQUEST_RUN_ID: requestRunId,
      RUNNER_TEMP: '/runner/temp',
      TMPDIR: '/runner/temp',
      PATH: '/usr/bin',
      ImageOS: 'ubuntu26',
      ImageVersion: '20260927.149.1'
    });
  });

  it('emits only allowlisted diagnostic lines and rejects free-text output', () => {
    const context = validContext();
    const stdout = [
      'failureCode=NONE',
      'imageOS=ubuntu26',
      'imageVersion=20260927.149.1',
      `node=${process.version}`,
      `openssl=${process.versions.openssl}`,
      `diagnosticWorkflowCommit=${context.diagnosticWorkflowCommit}`,
      `requestWorkflowCommit=${context.requestWorkflowCommit}`,
      `sourceCommit=${context.sourceCommit}`,
      `requestRunId=${context.requestRunId}`,
      `requestSha256=${context.requestSha256}`,
      `attestationBlob=${context.attestationBlob}`,
      `keyFileBlob=${context.keyFileBlob}`,
      'targetRef=refs/heads/master'
    ].join('\n') + '\n';

    expect(() => assertAllowlistedDiagnostic({stdout, stderr: '', status: 0, context})).not.toThrow();
    expect(() => assertAllowlistedDiagnostic({
      stdout: stdout.replace('targetRef=refs/heads/master', 'endpoint=wss://canary.example.test'),
      stderr: '',
      status: 0,
      context
    })).toThrow(/diagnostic output is invalid/);
  });

  it('runs diagnose-target without tokens or GITHUB_OUTPUT and preserves its redacted output', () => {
    const {directory, artifactDirectory} = requestArtifact();
    const contextPath = join(directory, 'comparison.json');
    const outputPath = join(directory, 'github-output');
    writeFileSync(contextPath, JSON.stringify(validContext()));
    writeFileSync(outputPath, '');
    const result = spawnSync(process.execPath, [
      'scripts/private-artifact-target-comparison.mjs',
      'diagnose',
      contextPath,
      artifactDirectory
    ], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        GITHUB_SHA: diagnosticWorkflowCommit,
        RUNNER_TEMP: directory,
        ImageOS: 'ubuntu26',
        ImageVersion: '20260927.149.1',
        GH_TOKEN: 'canary-token',
        GITHUB_TOKEN: 'canary-token',
        ACTIONS_RUNTIME_TOKEN: 'canary-token',
        GITHUB_OUTPUT: outputPath,
        MTPROTO_PRIVATE_ENDPOINT: 'wss://canary.example.test/apiws'
      }
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toBe([
      'failureCode=NONE',
      'imageOS=ubuntu26',
      'imageVersion=20260927.149.1',
      `node=${process.version}`,
      `openssl=${process.versions.openssl}`,
      `diagnosticWorkflowCommit=${diagnosticWorkflowCommit}`,
      `requestWorkflowCommit=${requestWorkflowCommit}`,
      `sourceCommit=${requestWorkflowCommit}`,
      `requestRunId=${requestRunId}`,
      `requestSha256=${REQUEST_SHA256}`,
      `attestationBlob=${ATTESTATION_BLOB}`,
      `keyFileBlob=${KEY_FILE_BLOB}`,
      'targetRef=refs/heads/master'
    ].join('\n') + '\n');
    expect(result.stdout).not.toContain('canary');
    expect(readFileSync(outputPath, 'utf8')).toBe('');
  });

  it('assigns distinct exit codes to every comparison failure', () => {
    const exitCodes = Object.values(COMPARISON_EXIT_CODES);

    expect(new Set(exitCodes).size).toBe(exitCodes.length);
  });

  it('reports a tampered request with its provenance exit code before diagnostics', () => {
    const {directory, artifactDirectory} = requestArtifact('{"targetRef": "refs/heads/master"}\n');
    const contextPath = join(directory, 'comparison.json');
    writeFileSync(contextPath, JSON.stringify(validContext()));
    const result = spawnSync(process.execPath, [
      'scripts/private-artifact-target-comparison.mjs',
      'diagnose',
      contextPath,
      artifactDirectory
    ], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        RUNNER_TEMP: directory
      }
    });

    expect(result.status).toBe(COMPARISON_EXIT_CODES.REQUEST_HASH_MISMATCH);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  it('defines one master-only, nonpublishing four-leg workflow', () => {
    const workflow = readFileSync(join(repositoryRoot, '.github/workflows/private-artifact-target-comparison.yml'), 'utf8');
    const inputBlock = workflow.match(/^  workflow_dispatch:\n    inputs:\n([\s\S]*?)^permissions:/m)?.[1];
    const inputNames = [...(inputBlock || '').matchAll(/^      ([a-z][a-z0-9_]*):/gm)].map((match) => match[1]);
    const steps = new Map(workflow.split(/^      - name: /m).slice(1).map((step) => [step.split('\n', 1)[0], step]));
    const stepNames = [...steps.keys()];
    const runBody = (step) => {
      const lines = step.split('\n');
      const start = lines.findIndex((line) => /^        run:/.test(line));
      return start === -1 ? '' : lines.slice(start + 1).join('\n');
    };

    expect(inputNames).toEqual(['request_run_id', 'issue']);
    expect(workflow).toContain('if: github.ref == \'refs/heads/master\'');
    expect(workflow).toContain('fail-fast: false');
    expect(workflow).toContain('runner: ubuntu-24.04');
    expect(workflow).toContain('runner: ubuntu-26.04');
    expect(workflow.match(/node: image/g)).toHaveLength(2);
    expect(workflow.match(/node: pinned/g)).toHaveLength(2);
    expect(workflow).toContain('fetch-depth: 0');
    expect(workflow).toContain('persist-credentials: false');
    expect(workflow).toContain('node-version: 24.18.0');
    expect(workflow).not.toContain('cache:');
    expect(workflow).toContain('actions: read');
    expect(workflow).toContain('contents: read');
    expect(workflow).not.toMatch(/upload-artifact|GITHUB_OUTPUT|pnpm install|secrets\./);

    for(const name of ['Validate request run metadata', 'Download the data-only request artifact']) {
      expect(steps.get(name)).toContain('GH_TOKEN: ${{ github.token }}');
    }
    expect(stepNames.indexOf('Validate request run metadata')).toBeLessThan(stepNames.indexOf('Download the data-only request artifact'));
    expect(stepNames.indexOf('Download the data-only request artifact')).toBeLessThan(stepNames.indexOf('Verify request and resolved source provenance'));
    expect(stepNames.indexOf('Verify request and resolved source provenance')).toBeLessThan(stepNames.indexOf('Run redacted private-target diagnostic'));
    expect(steps.get('Run redacted private-target diagnostic')).not.toMatch(/GH_TOKEN|GITHUB_TOKEN|github\.token|secrets\./);
    for(const step of steps.values()) {
      const body = runBody(step);
      if(body) expect(body).not.toContain('${{');
    }
  });

  it('fetches git history for request ancestry validation in Pull Request CI', () => {
    const workflow = readFileSync(join(repositoryRoot, '.github/workflows/ci.yml'), 'utf8');
    const checkoutStep = workflow.split('      - name: Check out code\n')[1]?.split('\n      - name: ')[0];

    expect(checkoutStep).toContain('fetch-depth: 0');
  });

  it('uses workflow-revision pool code while testing the reviewed private target', () => {
    const workflow = readFileSync(join(repositoryRoot, '.github/workflows/ci.yml'), 'utf8');
    const scripts = JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8')).scripts;
    const poolScriptCheckoutStep = workflow.split('      - name: Check out workflow revision for web checks\n')[1]?.split('\n      - name: ')[0];
    const testStep = workflow.split('      - name: Run independent web checks in a three-worker pool\n')[1]?.split('\n      - name: ')[0];
    const buildStep = workflow.split('      - name: Build and audit production bundle\n')[1]?.split('\n      - name: ')[0];
    const pool = readFileSync(join(repositoryRoot, '.github/scripts/run-test-web-pool.sh'), 'utf8');

    expect(workflow).toContain('node scripts/private-artifact-release.mjs write-target-outputs');
    expect(poolScriptCheckoutStep).toContain('ref: ${{ github.workflow_sha }}');
    expect(poolScriptCheckoutStep).toContain('path: .ci-workflow');
    expect(poolScriptCheckoutStep).toContain('sparse-checkout: |');
    expect(poolScriptCheckoutStep).toContain('.github/scripts/run-test-web-pool.sh');
    expect(poolScriptCheckoutStep).toContain('sparse-checkout-cone-mode: false');
    expect(testStep).toContain('working-directory: ${{ github.workspace }}');
    expect(testStep).toContain('run: bash .ci-workflow/.github/scripts/run-test-web-pool.sh checks');
    expect(testStep).not.toContain('MTPROTO_');
    expect(workflow).toContain('run: pnpm run generate-changelog');
    expect(scripts['check-bundle']).toBe('node scripts/check-bundle-mangling.mjs');
    expect(buildStep).toContain('MTPROTO_TARGET_MODE: ${{ steps.target.outputs.mode }}');
    expect(buildStep).toContain('MTPROTO_PRIVATE_ENDPOINT: ${{ steps.target.outputs.endpoint }}');
    expect(buildStep).toContain('MTPROTO_PRIVATE_RSA_PUBLIC_KEY_FILE: ${{ steps.target.outputs.key_file }}');
    expect(buildStep).toContain('run: pnpm exec vite build && pnpm run check-bundle');
    expect(pool).toContain('worker_limit=3');
    expect(pool).toContain('stages=(unit-tests typecheck lint)');
    expect(pool).toContain('pnpm test --run');
    expect(pool).toContain('pnpm run typecheck');
    expect(pool).toContain('wait -n || true');
    expect(pool).toContain('sed -u');
    expect(pool).not.toContain('sed --unbuffered');
    expect(pool).toContain('::error title=test: web / %s::stage %s failed with exit code %s');
    expect(workflow).toContain('      - test-web-custom-server\n');
    expect(workflow).toContain('      - check-web-source-map\n');
  });

  it('reports a failed pool stage and exits unsuccessfully', () => {
    const directory = temporaryDirectory();
    const binDirectory = join(directory, 'bin');
    const runnerTemp = join(directory, 'runner-temp');
    const markerDirectory = join(directory, 'markers');
    const callLog = join(directory, 'pnpm-calls.log');
    const sourceCheckout = join(directory, 'source-checkout');
    const fakePnpm = join(binDirectory, 'pnpm');

    mkdirSync(binDirectory);
    mkdirSync(markerDirectory);
    mkdirSync(sourceCheckout);
    const physicalSourceCheckout = realpathSync(sourceCheckout);
    writeFileSync(fakePnpm, `#!/usr/bin/env bash
set -euo pipefail
printf '%s|%s\\n' "$PWD" "$*" >> "$PNPM_CALL_LOG"
case "$*" in
  'test --run') stage=unit-tests ;;
  'run typecheck') stage=typecheck ;;
  'run lint') stage=lint ;;
  *) exit 99 ;;
esac
: > "$PNPM_STAGE_MARKERS/$stage"
for _ in {1..200}; do
  if [[ -f "$PNPM_STAGE_MARKERS/unit-tests" && -f "$PNPM_STAGE_MARKERS/typecheck" && -f "$PNPM_STAGE_MARKERS/lint" ]]; then
    printf 'all three stages started\\n'
    break
  fi
  sleep 0.05
done
if [[ ! -f "$PNPM_STAGE_MARKERS/unit-tests" || ! -f "$PNPM_STAGE_MARKERS/typecheck" || ! -f "$PNPM_STAGE_MARKERS/lint" ]]; then
  printf 'pool stages did not overlap\\n' >&2
  exit 93
fi
if [[ "$stage" == unit-tests ]]; then
  printf 'intentional unit test failure\\n' >&2
  exit 17
fi
`);
    execFileSync('chmod', ['+x', fakePnpm]);

    const result = spawnSync('bash', [join(repositoryRoot, '.github/scripts/run-test-web-pool.sh'), 'checks'], {
      cwd: sourceCheckout,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${binDirectory}:${process.env.PATH}`,
        PNPM_CALL_LOG: callLog,
        PNPM_STAGE_MARKERS: markerDirectory,
        RUNNER_TEMP: runnerTemp
      }
    });

    expect(result.status).toBe(1);
    const output = result.stdout + result.stderr;
    expect(output).toContain('::error title=test: web / unit-tests::stage unit-tests failed with exit code 17');
    expect(output).toContain('[unit-tests] all three stages started');
    expect(output).toContain('[typecheck] all three stages started');
    expect(output).toContain('[lint] all three stages started');
    expect(readdirSync(markerDirectory).sort()).toEqual(['lint', 'typecheck', 'unit-tests']);
    expect(readFileSync(callLog, 'utf8').trim().split('\n')).toEqual(expect.arrayContaining([
      `${physicalSourceCheckout}|test --run`,
      `${physicalSourceCheckout}|run typecheck`,
      `${physicalSourceCheckout}|run lint`
    ]));
  });

  it('runs the source-map default-binding audit outside the deploy artifact path', () => {
    const workflow = readFileSync(join(repositoryRoot, '.github/workflows/ci.yml'), 'utf8');
    const auditStep = workflow.split('      - name: Audit default bindings in an isolated source-mapped build\n')[1]
    ?.split('\n      - name: ')[0];

    expect(workflow).toContain('name: \'check: web-source-map\'');
    expect(auditStep).toContain('CI: \'true\'');
    expect(auditStep).toContain('MTPROTO_SOURCE_MAP_AUDIT: \'1\'');
    expect(auditStep).toContain('mktemp -d "$RUNNER_TEMP/teagram-source-map-audit.XXXXXX"');
    expect(auditStep).toContain('pnpm exec vite build --outDir "$audit_dir"');
    expect(auditStep).toContain('trap \'rm -rf "$audit_dir"\' EXIT');
    expect(auditStep).toContain('env -u MTPROTO_TARGET_MODE');
    expect(auditStep).toContain('pnpm run check-bundle -- "$audit_dir"');
  });

  it('keeps the private server-selection bootstrap free of production route literals', () => {
    const bootstrap = readFileSync(join(repositoryRoot, 'src/bootstrap.ts'), 'utf8');

    expect(bootstrap).not.toContain('teagram.tailaa4918.ts.net');
    expect(bootstrap).not.toMatch(/wss:\/\/\$\{/);
  });

  it('runs the private and standard auth browser smoke in CI', () => {
    const workflow = readFileSync(join(repositoryRoot, '.github/workflows/ci.yml'), 'utf8');
    const scripts = JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8')).scripts;

    expect(scripts['test:private-auth']).toContain('playwright test -c playwright.private-auth.config.ts e2e/privateUsernameSignIn.spec.ts e2e/privateUsernameSignInTurnstile.spec.ts e2e/privateUsernameRegistration.spec.ts');
    expect(scripts['test:private-auth']).toContain('e2e/guestSignup.spec.ts');
    expect(scripts['test:private-auth']).toContain('e2e/customServerRegistration.spec.ts e2e/customServerLocalSignIn.spec.ts');
    expect(scripts['test:private-auth']).toContain('pnpm run test:standard-auth');
    expect(scripts['test:standard-auth']).toBe('playwright test -c playwright.standard-auth.config.ts e2e/standardSignupTurnstile.spec.ts e2e/standardPasswordTurnstile.spec.ts e2e/desktopTurnstileChallenge.spec.ts');
    expect(workflow).toContain('pnpm exec playwright install chromium firefox');
    expect(workflow).not.toContain('pnpm exec playwright install --with-deps');
    expect(workflow).toContain('run: pnpm exec playwright test -c playwright.private-auth.config.ts e2e/privateUsernameSignIn.spec.ts e2e/privateUsernameSignInTurnstile.spec.ts e2e/privateUsernameRegistration.spec.ts e2e/userInvites.spec.ts e2e/guestSignup.spec.ts e2e/customServerRegistration.spec.ts e2e/chatHiddenVisibility.spec.ts');
    expect(workflow).toContain('run: pnpm exec playwright test -c playwright.private-auth.config.ts e2e/customServerLocalSignIn.spec.ts --project=chromium --workers=1 --grep \'creates a guest on the real custom server without Turnstile and restores it after reload|opens a hosted invite only after consent and signs up on its named server|adds a hosted invite account in the reserved slot on its manually selected server|signs in to a second account over the app in the same tab and switches between them|creates a guest on the default server and opens a v1 profile link|completes one key exchange before|refused at the limit succeeds on a later|signs up over the worker of|is refused with a toast|is refused on the card|gives a new channel an invite link, revokes it and makes the channel public\'');
    expect(workflow).toContain('run: pnpm exec playwright test -c playwright.private-auth.config.ts e2e/customServerLocalSignIn.spec.ts --project=chromium --workers=1 --reporter=list,json --grep-invert \'creates a guest on the real custom server without Turnstile and restores it after reload|opens a hosted invite only after consent and signs up on its named server|adds a hosted invite account in the reserved slot on its manually selected server|signs in to a second account over the app in the same tab and switches between them|creates a guest on the default server and opens a v1 profile link|completes one key exchange before|refused at the limit succeeds on a later|signs up over the worker of|is refused with a toast|is refused on the card|gives a new channel an invite link, revokes it and makes the channel public\'');
    expect(workflow.match(/TG_RATE_LIMIT_SEND_CODE_IP=50/g)).toHaveLength(2);
    expect(workflow).toContain('private-artifact-chromium');
    expect(workflow).toContain('private-artifact-firefox');
    expect(workflow).toContain('--grep "private artifact"');

    const smokeStep = workflow.split('      - name: Run private username auth browser smoke\n')[1]
    ?.split('\n      - name: ')[0];
    expect(smokeStep).not.toContain('MTPROTO_');
    expect(smokeStep).not.toContain('TWEB_REGISTRATION_E2E');
  });

  it('pins the Atlas setup action to the reviewed v0.3 commit', () => {
    const workflow = readFileSync(join(repositoryRoot, '.github/workflows/ci.yml'), 'utf8');

    expect(workflow).toContain('uses: ariga/setup-atlas@2f3c785c89a15e1c0d07bcae3900fb5feb969eea # v0.3');
    expect(workflow).not.toMatch(/uses: ariga\/setup-atlas@v/);
  });
});
