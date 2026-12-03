import {resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ARTIFACT_LIST_PATH = '/twirp/github.actions.results.api.v1.ArtifactService/ListArtifacts';
const LOOKUP_TIMEOUT_MS = 120_000;
const REQUEST_TIMEOUT_MS = 15_000;
const INITIAL_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 15_000;

function fail(message) {
  throw new Error(`[pages-artifact] ${message}`);
}

function isRetryableLookupError(error) {
  return error?.retryable === true || error?.name === 'AbortError' || error instanceof TypeError;
}

function getBackendIds(runtimeToken) {
  if(typeof runtimeToken !== 'string') fail('ACTIONS_RUNTIME_TOKEN is unavailable');

  const tokenParts = runtimeToken.split('.');
  if(tokenParts.length !== 3 || !tokenParts[1]) fail('ACTIONS_RUNTIME_TOKEN is invalid');

  let claims;
  try {
    claims = JSON.parse(Buffer.from(tokenParts[1], 'base64url').toString('utf8'));
  } catch {
    fail('ACTIONS_RUNTIME_TOKEN claims could not be decoded');
  }
  if(!claims || typeof claims !== 'object') fail('ACTIONS_RUNTIME_TOKEN claims are invalid');

  const resultsScope = typeof claims.scp === 'string'
    ? claims.scp.split(/\s+/).find((scope) => scope.startsWith('Actions.Results:'))
    : undefined;
  const scopeParts = resultsScope?.split(':');
  if(scopeParts?.length !== 3 || !scopeParts[1] || !scopeParts[2]) {
    fail('ACTIONS_RUNTIME_TOKEN has no valid Actions.Results scope');
  }

  return {
    workflowRunBackendId: scopeParts[1],
    workflowJobRunBackendId: scopeParts[2]
  };
}

export async function listArtifactsFromRuntime({
  runtimeToken = process.env.ACTIONS_RUNTIME_TOKEN,
  resultsUrl = process.env.ACTIONS_RESULTS_URL || process.env.ACTIONS_RUNTIME_URL,
  fetchImpl = globalThis.fetch,
  requestTimeoutMs = REQUEST_TIMEOUT_MS
} = {}) {
  if(typeof fetchImpl !== 'function') fail('fetch is unavailable in this action runtime');
  if(typeof resultsUrl !== 'string' || !resultsUrl) fail('Actions artifact service URL is unavailable');
  if(!Number.isFinite(requestTimeoutMs) || requestTimeoutMs <= 0) fail('request timeout must be positive');

  const backendIds = getBackendIds(runtimeToken);
  let endpoint;
  try {
    endpoint = new URL(ARTIFACT_LIST_PATH, new URL(resultsUrl).origin);
  } catch {
    fail('Actions artifact service URL is invalid');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), requestTimeoutMs);
  try {
    // Match deploy-pages' internal lookup; the REST artifact list can become visible earlier.
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${runtimeToken}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify(backendIds),
      signal: controller.signal
    });

    if(response.status === 429 || response.status >= 500) {
      const error = new Error(`Actions artifact service returned HTTP ${response.status}`);
      error.retryable = true;
      throw error;
    }
    if(!response.ok) fail(`Actions artifact service returned HTTP ${response.status}`);

    const data = await response.json();
    if(!data || typeof data !== 'object' || Array.isArray(data)) {
      fail('Actions artifact service returned an invalid response');
    }
    const artifacts = data.artifacts ?? [];
    if(!Array.isArray(artifacts)) fail('Actions artifact service returned an invalid artifact list');
    return artifacts.map((artifact) => {
      if(!artifact || typeof artifact !== 'object' || Array.isArray(artifact) || artifact.database_id === undefined) {
        return artifact;
      }
      return {...artifact, databaseId: artifact.database_id};
    });
  } catch(error) {
    if(error?.retryable === true || error?.name === 'AbortError' || error instanceof TypeError) throw error;
    if(error instanceof Error && error.message.startsWith('[pages-artifact]')) throw error;
    throw new Error('Actions artifact service lookup failed', {cause: error});
  } finally {
    clearTimeout(timeout);
  }
}

function findExactArtifact(artifacts, expectedId, expectedName) {
  if(!Array.isArray(artifacts)) fail('artifact lookup returned an invalid list');
  if(artifacts.some((artifact) => !artifact || typeof artifact !== 'object')) {
    fail('artifact lookup returned invalid artifact metadata');
  }

  const byId = artifacts.filter((artifact) => String(artifact.databaseId ?? artifact.id) === expectedId);
  const byName = artifacts.filter((artifact) => artifact.name === expectedName);

  if(byId.length > 1) fail(`artifact ID ${expectedId} appeared more than once`);
  if(byName.length > 1) fail(`artifact name ${expectedName} appeared more than once`);
  if(byId.length === 1 && byId[0].name !== expectedName) {
    fail(`artifact ID ${expectedId} is not named ${expectedName}`);
  }
  if(byName.length === 1 && String(byName[0].databaseId ?? byName[0].id) !== expectedId) {
    fail(`artifact name ${expectedName} belongs to a different artifact ID`);
  }

  return byId.length === 1 && byName.length === 1 ? byId[0] : null;
}

export async function waitForPagesArtifact({
  artifactId,
  artifactName,
  runId = process.env.GITHUB_RUN_ID,
  runAttempt = process.env.GITHUB_RUN_ATTEMPT,
  runtimeToken = process.env.ACTIONS_RUNTIME_TOKEN,
  resultsUrl = process.env.ACTIONS_RESULTS_URL || process.env.ACTIONS_RUNTIME_URL,
  fetchImpl = globalThis.fetch,
  lookupArtifacts,
  now = () => Date.now(),
  sleep = (duration) => new Promise((resolveSleep) => setTimeout(resolveSleep, duration)),
  timeoutMs = LOOKUP_TIMEOUT_MS
} = {}) {
  const expectedId = String(artifactId ?? '');
  if(!/^[1-9]\d*$/.test(expectedId)) fail('artifact ID must be a positive integer');
  if(!/^\d+$/.test(String(runId ?? ''))) fail('GITHUB_RUN_ID is invalid');
  if(!/^[1-9]\d*$/.test(String(runAttempt ?? ''))) fail('GITHUB_RUN_ATTEMPT is invalid');
  const expectedName = `github-pages-${runId}-${runAttempt}`;
  if(artifactName !== expectedName) fail('artifact name does not match the current run and attempt');
  if(!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > LOOKUP_TIMEOUT_MS) {
    fail(`lookup timeout must be between 1 and ${LOOKUP_TIMEOUT_MS} milliseconds`);
  }
  if(typeof now !== 'function' || typeof sleep !== 'function') fail('clock and sleep must be functions');

  const lookup = lookupArtifacts ?? ((requestTimeoutMs) => listArtifactsFromRuntime({
    runtimeToken,
    resultsUrl,
    fetchImpl,
    requestTimeoutMs
  }));
  if(typeof lookup !== 'function') fail('artifact lookup must be a function');

  const deadline = now() + timeoutMs;
  let delayMs = INITIAL_RETRY_DELAY_MS;
  let attempts = 0;
  let lastMiss = 'artifact was not listed';
  let lastLookupError;

  while(now() < deadline) {
    const remainingMs = deadline - now();
    attempts += 1;
    let lookupFailed = false;
    let artifacts;

    try {
      artifacts = await lookup(Math.min(REQUEST_TIMEOUT_MS, remainingMs));
    } catch(error) {
      if(!isRetryableLookupError(error)) throw error;
      lookupFailed = true;
      lastLookupError = error;
      lastMiss = 'artifact service lookup was transiently unavailable';
    }

    if(!lookupFailed) {
      const artifact = findExactArtifact(artifacts, expectedId, expectedName);
      if(artifact) return {artifact, attempts};
      lastMiss = 'exact artifact was not listed';
    }

    const remainingAfterLookupMs = deadline - now();
    if(remainingAfterLookupMs <= 0) break;
    await sleep(Math.min(delayMs, remainingAfterLookupMs));
    delayMs = Math.min(delayMs * 2, MAX_RETRY_DELAY_MS);
  }

  const lastErrorDetails = lastLookupError
    ? `; last lookup error: ${lastLookupError.message || String(lastLookupError)}${lastLookupError.cause?.code ? ` (cause code: ${lastLookupError.cause.code})` : ''}`
    : '';
  fail(`artifact ${expectedName} (ID ${expectedId}) was not available after ${attempts} bounded lookups in ${timeoutMs} ms; Pages deployment was not started (${lastMiss}${lastErrorDetails})`);
}

async function main() {
  const {attempts} = await waitForPagesArtifact({
    artifactId: process.env.INPUT_ARTIFACT_ID,
    artifactName: process.env.INPUT_ARTIFACT_NAME
  });
  console.log(`Current-attempt Pages artifact is visible after ${attempts} lookup(s)`);
}

if(process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    if(error instanceof Error && error.cause !== undefined) {
      console.error('[pages-artifact] cause:', error.cause);
    }
    process.exitCode = 1;
  });
}
