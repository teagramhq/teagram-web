import assert from 'node:assert/strict';
import test from 'node:test';
import {waitForPagesArtifact} from '../actions/wait-pages-artifact/index.mjs';

const RUN_ID = '1234567890';
const RUN_ATTEMPT = '2';
const ARTIFACT_ID = '14937324621';
const ARTIFACT_NAME = `github-pages-${RUN_ID}-${RUN_ATTEMPT}`;
const RUNTIME_TOKEN = makeRuntimeToken();
const RESULTS_URL = 'https://artifact-results.example/actions/path';

function makeRuntimeToken() {
  const claims = {
    scp: `Actions.ExampleScope Actions.Results:run-backend-id:job-backend-id`
  };
  const encodedClaims = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `header.${encodedClaims}.signature`;
}

function response(status, data) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => data
  };
}

test('retries the artifact service until the exact current-attempt artifact is visible', async () => {
  let now = 0;
  let calls = 0;
  const delays = [];
  const result = await waitForPagesArtifact({
    artifactId: ARTIFACT_ID,
    artifactName: ARTIFACT_NAME,
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    runtimeToken: RUNTIME_TOKEN,
    resultsUrl: RESULTS_URL,
    timeoutMs: 120_000,
    now: () => now,
    sleep: async (duration) => {
      delays.push(duration);
      now += duration;
    },
    fetchImpl: async (url, options) => {
      calls += 1;
      assert.equal(new URL(url).origin, 'https://artifact-results.example');
      assert.equal(new URL(url).pathname, '/twirp/github.actions.results.api.v1.ArtifactService/ListArtifacts');
      assert.equal(options.method, 'POST');
      assert.equal(options.headers.authorization, `Bearer ${RUNTIME_TOKEN}`);
      assert.deepEqual(JSON.parse(options.body), {
        workflowRunBackendId: 'run-backend-id',
        workflowJobRunBackendId: 'job-backend-id'
      });

      if(calls === 1) return response(200, {});
      if(calls === 2) return response(200, {artifacts: []});
      if(calls === 3) return response(503, {});
      return response(200, {artifacts: [{name: ARTIFACT_NAME, database_id: ARTIFACT_ID}]});
    }
  });

  assert.equal(result.artifact.databaseId, ARTIFACT_ID);
  assert.equal(result.attempts, 4);
  assert.equal(calls, 4);
  assert.deepEqual(delays, [1_000, 2_000, 4_000]);
});

test('fails closed when the current-attempt name belongs to another artifact ID', async () => {
  let calls = 0;
  await assert.rejects(waitForPagesArtifact({
    artifactId: ARTIFACT_ID,
    artifactName: ARTIFACT_NAME,
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    lookupArtifacts: async () => {
      calls += 1;
      return [{name: ARTIFACT_NAME, databaseId: '14937324622'}];
    },
    sleep: async () => assert.fail('a mismatched artifact must not be retried')
  }), /belongs to a different artifact ID/);
  assert.equal(calls, 1);
});

test('fails after the bounded lookup deadline when the artifact remains absent', async () => {
  let now = 0;
  let calls = 0;
  await assert.rejects(waitForPagesArtifact({
    artifactId: ARTIFACT_ID,
    artifactName: ARTIFACT_NAME,
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    timeoutMs: 2_500,
    lookupArtifacts: async () => {
      calls += 1;
      return [];
    },
    now: () => now,
    sleep: async (duration) => {
      now += duration;
    }
  }), /not available after 2 bounded lookups in 2500 ms; Pages deployment was not started/);
  assert.equal(calls, 2);
});

test('preserves the last retryable lookup error and cause code after the deadline', async () => {
  let now = 0;
  let calls = 0;
  await assert.rejects(waitForPagesArtifact({
    artifactId: ARTIFACT_ID,
    artifactName: ARTIFACT_NAME,
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    timeoutMs: 2_500,
    lookupArtifacts: async () => {
      calls += 1;
      throw new TypeError('fetch failed', {
        cause: Object.assign(new Error('socket reset'), {code: 'ECONNRESET'})
      });
    },
    now: () => now,
    sleep: async (duration) => {
      now += duration;
    }
  }), (error) => {
    assert.match(error.message, /last lookup error: fetch failed \(cause code: ECONNRESET\)/);
    return true;
  });
  assert.equal(calls, 2);
});

test('rejects a Pages artifact name from a previous run attempt before lookup', async () => {
  let calls = 0;
  await assert.rejects(waitForPagesArtifact({
    artifactId: ARTIFACT_ID,
    artifactName: `github-pages-${RUN_ID}-1`,
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    lookupArtifacts: async () => {
      calls += 1;
      return [];
    }
  }), /does not match the current run and attempt/);
  assert.equal(calls, 0);
});
