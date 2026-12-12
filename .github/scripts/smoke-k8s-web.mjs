import {lstatSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fetchDeploymentResponse, verifyDeploymentAssetManifest} from './deployment-assets.mjs';

// Matches GitHub Pages: /turnstile serves turnstile.html, any other missing path answers 404 with the app shell.
// Each route is compared with a route served the same way, so the service proxy's HTML rewriting cancels out.
async function fetchRoute(base, path) {
  const url = new URL(path || './', base);
  const response = await fetchDeploymentResponse(url, {cache: 'no-store', redirect: 'error'});
  return {status: response.status, headers: response.headers, body: Buffer.from(await response.arrayBuffer())};
}

// A path named for this build's commit, so no page the build ships can answer at it. A shipped page such as
// devices.html answers 200 at its own path, and the route parity check covers those paths.
function unknownProbePath(sourceCommit) {
  return 'no-such-route-' + sourceCommit;
}

// The service proxy prepends its own directives to Cache-Control, so it is checked as a list that contains no-store.
const turnstileHeaderContract = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin'
};

// Names each header that differs from the contract, with the value received, so a failing deploy shows what the proxy sent.
function missingTurnstileHeaders(headers) {
  const missing = [];
  for(const [name, value] of Object.entries(turnstileHeaderContract)) {
    if(headers.get(name) !== value) missing.push(name + ' is ' + JSON.stringify(headers.get(name)) + ', want ' + value);
  }
  const cacheControl = (headers.get('cache-control') || '').split(',').map((directive) => directive.trim());
  if(!cacheControl.includes('no-store')) missing.push('cache-control is ' + JSON.stringify(headers.get('cache-control')) + ', want no-store among its directives');
  // A browser keeps the first frame-ancestors and ignores any repeat, so the only one must be 'none'.
  const directives = (headers.get('content-security-policy') || '').split(';').map((directive) => directive.trim());
  const frameAncestors = directives.filter((directive) => directive.split(/\s+/)[0].toLowerCase() === 'frame-ancestors');
  if(frameAncestors.length !== 1 || frameAncestors[0] !== "frame-ancestors 'none'") {
    missing.push("content-security-policy must have exactly one frame-ancestors directive, 'none'");
  }
  return missing;
}

async function verifyRouteContract(base, probePath) {
  const page = await fetchRoute(base, 'turnstile.html');
  if(page.status !== 200) throw new Error('/turnstile.html returned HTTP ' + page.status + ', expected 200');

  const turnstile = await fetchRoute(base, 'turnstile');
  if(turnstile.status !== 200) throw new Error('/turnstile returned HTTP ' + turnstile.status + ', expected 200');
  const missing = missingTurnstileHeaders(turnstile.headers);
  if(missing.length > 0) throw new Error('/turnstile is missing the Turnstile security headers: ' + missing.join('; '));
  if(turnstile.headers.get('content-security-policy') !== page.headers.get('content-security-policy')) {
    throw new Error('/turnstile content-security-policy differs from /turnstile.html');
  }
  if(!turnstile.body.equals(page.body)) throw new Error('/turnstile body differs from /turnstile.html');

  const root = await fetchRoute(base, '');
  if(root.status !== 200) throw new Error('/ returned HTTP ' + root.status + ', expected 200');

  const unknown = await fetchRoute(base, probePath);
  if(unknown.status !== 404) throw new Error('/' + probePath + ' returned HTTP ' + unknown.status + ', expected 404');
  if(!unknown.body.equals(root.body)) throw new Error('/' + probePath + ' body differs from /');

  // A shipped directory has no index, so it must answer 404 with the app shell, not a listing or 403.
  const directory = await fetchRoute(base, 'assets/');
  if(directory.status !== 404) throw new Error('/assets/ returned HTTP ' + directory.status + ', expected 404');
  if(!directory.body.equals(root.body)) throw new Error('/assets/ body differs from /');
}

const baseUrl = new URL(process.argv[2] || 'http://127.0.0.1:8080');
if(!baseUrl.pathname.endsWith('/')) baseUrl.pathname += '/';
const expectedSourceCommit = process.argv[3];
const expectedArtifactDigest = process.argv[4];
const assetManifestPath = process.argv[5];

if((expectedSourceCommit === undefined) !== (expectedArtifactDigest === undefined)) {
  throw new Error('source commit and artifact digest must be provided together');
}
if(expectedSourceCommit !== undefined && !/^[0-9a-f]{40}$/.test(expectedSourceCommit)) {
  throw new Error('source commit must be a full 40-character SHA');
}
if(expectedArtifactDigest !== undefined && !/^sha256:[0-9a-f]{64}$/.test(expectedArtifactDigest)) {
  throw new Error('artifact digest must be a SHA-256 digest');
}
if(!assetManifestPath) throw new Error('published asset manifest path is required');

const manifestPath = resolve(assetManifestPath);
const manifestStat = lstatSync(manifestPath);
if(!manifestStat.isFile() || manifestStat.isSymbolicLink()) {
  throw new Error('published asset manifest must be a regular, non-symlink file');
}

let assetManifest;
try {
  assetManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
} catch {
  throw new Error('published asset manifest is invalid JSON');
}
if(assetManifest.sourceCommit !== expectedSourceCommit ||
  assetManifest.artifactDigest !== expectedArtifactDigest) {
  throw new Error('published asset manifest does not match the selected source and digest');
}

if(expectedSourceCommit !== undefined) {
  baseUrl.searchParams.set('deploy', expectedSourceCommit);
  const targetUrl = new URL('mtproto-target.json?deploy=' + expectedSourceCommit, baseUrl);
  const targetResponse = await fetchDeploymentResponse(targetUrl, {cache: 'no-store', redirect: 'error'});
  if(!targetResponse.ok) {
    throw new Error('artifact manifest returned HTTP ' + targetResponse.status);
  }

  let target;
  try {
    target = await targetResponse.json();
  } catch {
    throw new Error('artifact manifest is not JSON; the origin is serving the SPA fallback for /mtproto-target.json');
  }
  if(target.sourceCommit !== expectedSourceCommit || target.artifactDigest !== expectedArtifactDigest) {
    throw new Error('served artifact manifest does not match source ' + expectedSourceCommit);
  }
}

const verifiedAssets = await verifyDeploymentAssetManifest({
  manifest: assetManifest,
  sourceCommit: expectedSourceCommit,
  baseUrl: baseUrl.toString()
});
console.log('deployment_assets=verified files=' + verifiedAssets.length + ' sha=' + expectedSourceCommit);
console.log('web root and its published assets verified: ' + baseUrl.pathname);

await verifyRouteContract(baseUrl, unknownProbePath(assetManifest.sourceCommit));
console.log('routes verified: /turnstile serves the Turnstile page, unknown paths answer 404 with the app shell');
