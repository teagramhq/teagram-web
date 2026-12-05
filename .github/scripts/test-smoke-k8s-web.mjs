import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {test} from 'node:test';
import {createDeploymentAssetManifest} from './deployment-assets.mjs';
import {fileURLToPath} from 'node:url';

const smokeScript = fileURLToPath(new URL('./smoke-k8s-web.mjs', import.meta.url));
const manifestScript = fileURLToPath(new URL('./deployment-assets.mjs', import.meta.url));
const sourceCommit = '1'.repeat(40);
const artifactDigest = 'sha256:' + '2'.repeat(64);
const proxyPrefix = '/api/v1/namespaces/teagram/services/teagram-web/proxy/';

function createArtifact({commit = sourceCommit, digest = artifactDigest} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'teagram-web-asset-check-'));
  const content = new Map([
    ['index.html', '<link rel="modulepreload" href="/runtime.js"><script type="module" src="/app.js"></script>'],
    ['mtproto-target.json', JSON.stringify({sourceCommit: commit, artifactDigest: digest})],
    ['app.js', 'import "./runtime.js"; import("./bootstrap.js");'],
    ['runtime.js', 'export const runtime = true;'],
    ['bootstrap.js', 'export const load = () => import("./PrivateSignInCard-fixture.js");'],
    ['PrivateSignInCard-fixture.js', 'export default "current build";'],
    ['sw-fixture.js', 'self.addEventListener("install", () => {});']
  ]);
  for(const [path, body] of content) writeFileSync(join(root, path), body);
  const manifest = createDeploymentAssetManifest({rootDirectory: root, sourceCommit: commit, artifactDigest: digest});
  const manifestPath = join(root, 'deployment-assets.json');
  writeFileSync(manifestPath, JSON.stringify(manifest));
  return {root, manifest, manifestPath};
}

async function withArtifact(callback) {
  const artifact = createArtifact();
  try {
    await callback(artifact);
  } finally {
    rmSync(artifact.root, {recursive: true, force: true});
  }
}

async function withOrigin(root, callback, options = {}) {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    if(!url.pathname.startsWith(proxyPrefix)) {
      response.writeHead(404).end();
      return;
    }

    const relativePath = url.pathname.slice(proxyPrefix.length);
    const path = relativePath || 'index.html';
    let body;
    if(path === 'mtproto-target.json' && options.targetBody !== undefined) {
      body = options.targetBody;
    } else if(options.missingAssetPaths?.has(path)) {
      response.writeHead(404).end();
      return;
    } else if(options.staleAssetUrls?.has(url.pathname + url.search)) {
      body = 'from another build';
    } else if(options.staleAssetPaths?.has(path)) {
      body = 'from another build';
    } else if(options.stalledAssetPaths?.has(path)) {
      response.writeHead(200, {'content-type': 'application/javascript'});
      response.flushHeaders();
      return;
    } else if(existsSync(join(root, path))) {
      body = readFileSync(join(root, path));
    } else {
      response.writeHead(404).end();
      return;
    }

    const contentType = path.endsWith('.js')
      ? 'application/javascript'
      : path.endsWith('.json')
        ? 'application/json'
        : 'text/html';
    response.writeHead(200, {'content-type': contentType});
    response.end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');

  try {
    await callback('http://127.0.0.1:' + address.port + proxyPrefix, requests);
  } finally {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
}

async function runSmoke(url, manifestPath, timeoutSeconds) {
  const command = timeoutSeconds === undefined ? process.execPath : 'timeout';
  const args = timeoutSeconds === undefined ? [] : ['--kill-after=1s', timeoutSeconds + 's', process.execPath];
  args.push(
    smokeScript,
    url,
    sourceCommit,
    artifactDigest,
    manifestPath
  );
  const child = spawn(command, args);
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => stdout += chunk);
  child.stderr.setEncoding('utf8').on('data', (chunk) => stderr += chunk);
  const [status, signal] = await once(child, 'close');
  return {status, signal, stdout, stderr};
}

test('builds a manifest for index, app references, service worker, and PrivateSignInCard', () => {
  const artifact = createArtifact();
  try {
    const paths = artifact.manifest.files.map((file) => file.path);
    assert.deepEqual(paths, [
      'PrivateSignInCard-fixture.js',
      'app.js',
      'bootstrap.js',
      'index.html',
      'mtproto-target.json',
      'runtime.js',
      'sw-fixture.js'
    ]);
  } finally {
    rmSync(artifact.root, {recursive: true, force: true});
  }
});

test('rejects a referenced hashed app chunk missing from the published artifact', async () => {
  await withArtifact(async ({root}) => {
    writeFileSync(join(root, 'app.js'), 'import "./adminLogsResolver-abcdef123456.js";');
    assert.throws(
      () => createDeploymentAssetManifest({rootDirectory: root, sourceCommit, artifactDigest}),
      /referenced artifact asset is missing: adminLogsResolver-abcdef123456\.js/
    );
  });
});

test('rejects a referenced hashed JSON asset missing from the published artifact', async () => {
  await withArtifact(async ({root}) => {
    writeFileSync(join(root, 'app.js'), 'fetch("./translations-abcdef123456.json");');
    assert.throws(
      () => createDeploymentAssetManifest({rootDirectory: root, sourceCommit, artifactDigest}),
      /referenced artifact asset is missing: translations-abcdef123456\.json/
    );
  });
});

test('verifies a stale font referenced by an index-linked stylesheet', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    const fontPath = 'assets/fonts/interface-abcdef.woff2';
    writeFileSync(join(root, 'index.html'),
      '<link rel="modulepreload" href="/runtime.js"><link rel="stylesheet" href="/styles.css">' +
      '<script type="module" src="/app.js"></script>');
    writeFileSync(join(root, 'styles.css'), '@font-face{src:url("/' + fontPath + '") format("woff2")}');
    mkdirSync(join(root, 'assets/fonts'), {recursive: true});
    writeFileSync(join(root, fontPath), 'font from current artifact');
    const manifest = createDeploymentAssetManifest({rootDirectory: root, sourceCommit, artifactDigest});
    assert(manifest.files.some((file) => file.path === fontPath));
    writeFileSync(manifestPath, JSON.stringify(manifest));

    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /served asset assets\/fonts\/interface-abcdef\.woff2 differs from the published artifact/);
    }, {staleAssetPaths: new Set([fontPath])});
  });
});

test('allows the optional runtime deployment config to be absent from the artifact', () => {
  const artifact = createArtifact();
  try {
    writeFileSync(join(artifact.root, 'app.js'),
      'import "./runtime.js"; import("./bootstrap.js"); fetch("/teagram-config.json");');
    const manifest = createDeploymentAssetManifest({
      rootDirectory: artifact.root,
      sourceCommit,
      artifactDigest
    });
    assert(!manifest.files.some((file) => file.path === 'teagram-config.json'));
  } finally {
    rmSync(artifact.root, {recursive: true, force: true});
  }
});

test('manual redeploy can verify a publication that predates the asset verifier', () => {
  const oldSourceCommit = 'a'.repeat(40);
  const oldArtifactDigest = 'sha256:' + 'c'.repeat(64);
  const oldSource = mkdtempSync(join(tmpdir(), 'teagram-web-old-publication-'));
  const artifact = createArtifact({commit: oldSourceCommit, digest: oldArtifactDigest});
  try {
    assert.equal(existsSync(join(oldSource, '.github/scripts/deployment-assets.mjs')), false);
    const result = spawnSync(process.execPath, [
      manifestScript,
      'manifest',
      '--dist', artifact.root,
      '--commit', oldSourceCommit,
      '--artifact-digest', oldArtifactDigest
    ], {encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
    const manifest = JSON.parse(result.stdout);
    assert.equal(manifest.sourceCommit, oldSourceCommit);
    assert.equal(manifest.artifactDigest, oldArtifactDigest);
  } finally {
    rmSync(oldSource, {recursive: true, force: true});
    rmSync(artifact.root, {recursive: true, force: true});
  }
});

test('rejects an artifact manifest that serves a different digest', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    const wrongManifest = JSON.stringify({sourceCommit, artifactDigest: 'sha256:' + '3'.repeat(64)});
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /served artifact manifest does not match source/);
    }, {targetBody: wrongManifest});
  });
});

test('explains when the origin serves the SPA fallback for the artifact manifest', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /artifact manifest is not JSON; the origin is serving the SPA fallback for \/mtproto-target\.json/);
    }, {targetBody: '<html>fallback</html>'});
  });
});

test('rejects a stale PrivateSignInCard chunk even when the artifact manifest matches', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /served asset PrivateSignInCard-fixture\.js differs from the published artifact/);
    }, {staleAssetPaths: new Set(['PrivateSignInCard-fixture.js'])});
  });
});

test('rejects bytes stale only at the browser asset URL with its original query string', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    const browserPath = 'PrivateSignInCard-fixture.js';
    const browserQuery = '?cache=browser';
    writeFileSync(join(root, 'app.js'), 'import("./' + browserPath + browserQuery + '");');
    const manifest = createDeploymentAssetManifest({rootDirectory: root, sourceCommit, artifactDigest});
    writeFileSync(manifestPath, JSON.stringify(manifest));

    await withOrigin(root, async (url, requests) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /served asset PrivateSignInCard-fixture\.js\?cache=browser differs from the published artifact/);
      assert(requests.includes(proxyPrefix + browserPath + browserQuery));
      assert(!requests.includes(proxyPrefix + browserPath + '?deploy=' + sourceCommit));
      assert.deepEqual(manifest.files.find((file) => file.path === browserPath).queries, [browserQuery]);
    }, {staleAssetUrls: new Set([proxyPrefix + browserPath + browserQuery])});
  });
});

test('rejects a published asset that returns HTTP 404', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /served asset app\.js returned HTTP 404/);
    }, {missingAssetPaths: new Set(['app.js'])});
  });
});

test('bounds the smoke when a referenced asset response stalls', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    const stalledPath = 'PrivateSignInCard-fixture.js';
    await withOrigin(root, async (url, requests) => {
      const result = await runSmoke(url, manifestPath, 3);
      assert.equal(result.status, 124, result.stderr);
      assert(requests.includes(proxyPrefix + stalledPath));
    }, {stalledAssetPaths: new Set([stalledPath])});
  });
});

test('checks root-relative assets through the Kubernetes service proxy prefix', async () => {
  await withArtifact(async ({root, manifest, manifestPath}) => {
    await withOrigin(root, async (url, requests) => {
      const result = await runSmoke(url, manifestPath);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /deployment_assets=verified files=7/);
      assert.match(result.stdout, new RegExp('sha=' + sourceCommit));
      assert.equal(result.stderr, '');
      assert.equal(requests.length, manifest.files.length + 1);
      assert(requests.every((path) => path.startsWith(proxyPrefix)));
      assert(requests.includes(proxyPrefix + 'mtproto-target.json?deploy=' + sourceCommit));
      assert(requests.includes(proxyPrefix + 'app.js'));
      assert(!requests.includes(proxyPrefix + 'app.js?deploy=' + sourceCommit));
    });
  });
});
