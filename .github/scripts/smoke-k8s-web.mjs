import {lstatSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fetchDeploymentResponse, verifyDeploymentAssetManifest} from './deployment-assets.mjs';

const turnstileMarker = 'id="turnstile-scrollable"';
const appShellMarker = 'id="page-chats"';

// Matches GitHub Pages: /turnstile serves the Turnstile page, any other missing path answers 404 with the app shell.
async function verifyRouteContract(base) {
  const turnstile = await fetchDeploymentResponse(new URL('turnstile', base), {cache: 'no-store', redirect: 'error'});
  const turnstileBody = await turnstile.text();
  if(turnstile.status !== 200) throw new Error('/turnstile returned HTTP ' + turnstile.status + ', expected 200');
  if(!turnstileBody.includes(turnstileMarker)) throw new Error('/turnstile does not serve the Turnstile page');
  if(turnstile.headers.get('x-frame-options') !== 'DENY' ||
    turnstile.headers.get('cross-origin-opener-policy') !== 'same-origin' ||
    !(turnstile.headers.get('content-security-policy') || '').includes("frame-ancestors 'none'")) {
    throw new Error('/turnstile is missing the Turnstile security headers');
  }

  const unknown = await fetchDeploymentResponse(new URL('devices', base), {cache: 'no-store', redirect: 'error'});
  const unknownBody = await unknown.text();
  if(unknown.status !== 404) throw new Error('/devices returned HTTP ' + unknown.status + ', expected 404');
  if(!unknownBody.includes(appShellMarker)) throw new Error('/devices does not serve the app shell');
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

await verifyRouteContract(baseUrl);
console.log('routes verified: /turnstile serves the Turnstile page, unknown paths answer 404 with the app shell');
