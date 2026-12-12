import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {test} from 'node:test';
import {createDeploymentAssetManifest, deploymentAssetRequestPath} from './deployment-assets.mjs';
import {fileURLToPath} from 'node:url';

const smokeScript = fileURLToPath(new URL('./smoke-k8s-web.mjs', import.meta.url));
const sourceCommit = '1'.repeat(40);
const artifactDigest = 'sha256:' + '2'.repeat(64);
const proxyPrefix = '/api/v1/namespaces/teagram/services/teagram-web:http/proxy/';
const indexCheckPath = '.well-known/teagram-web/deployment-index.html';
const turnstileBody = '<main id="turnstile-scrollable"></main>';
const unknownProbePath = 'no-such-route-' + sourceCommit;
const turnstileHeaders = {
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin'
};

function createArtifact() {
  const root = mkdtempSync(join(tmpdir(), 'teagram-web-asset-check-'));
  const content = new Map([
    ['index.html', '<link rel="modulepreload" href="/runtime.js"><script type="module" src="/app.js"></script>'],
    ['mtproto-target.json', JSON.stringify({sourceCommit, artifactDigest})],
    ['app.js', 'import "./runtime.js"; import("./bootstrap.js");'],
    ['runtime.js', 'export const runtime = true;'],
    ['bootstrap.js', 'export const load = () => import("./PrivateSignInCard-fixture.js");'],
    ['PrivateSignInCard-fixture.js', 'export default "current build";'],
    ['sw-fixture.js', 'self.addEventListener("install", () => {});']
  ]);
  for(const [path, body] of content) writeFileSync(join(root, path), body);
  const manifest = createDeploymentAssetManifest({rootDirectory: root, sourceCommit, artifactDigest});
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
  const acceptedEncodings = [];
  const acceptedTypes = [];
  const server = createServer((request, response) => {
    requests.push(request.url);
    acceptedEncodings.push(request.headers['accept-encoding'] || '');
    acceptedTypes.push(request.headers.accept || '');
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    if(!url.pathname.startsWith(proxyPrefix)) {
      response.writeHead(404).end();
      return;
    }

    const relativePath = url.pathname.slice(proxyPrefix.length);
    const path = relativePath || 'index.html';
    // nginx serves /<path> from <path>.html when that page ships in the web root.
    if(!path.endsWith('/') && !path.endsWith('.html') && existsSync(join(root, path + '.html'))) {
      response.writeHead(200, {'content-type': 'text/html'}).end(readFileSync(join(root, path + '.html')));
      return;
    }
    if(path === 'turnstile' || path === 'turnstile.html' || path === unknownProbePath || path === 'assets/') {
      const route = {
        'turnstile.html': {
          status: options.turnstilePageStatus ?? 200,
          headers: options.turnstilePageHeaders ?? turnstileHeaders,
          body: turnstileBody
        },
        turnstile: {
          status: options.turnstileStatus ?? 200,
          headers: options.turnstileHeaders ?? turnstileHeaders,
          body: options.turnstileBody ?? turnstileBody
        },
        [unknownProbePath]: {
          status: options.probeStatus ?? 404,
          headers: {},
          body: options.probeBody ?? readFileSync(join(root, 'index.html'), 'utf8')
        },
        'assets/': {
          status: options.assetsStatus ?? 404,
          headers: {},
          body: options.assetsBody ?? readFileSync(join(root, 'index.html'), 'utf8')
        }
      }[path];
      const body = options.rewriteHtml ? route.body.replaceAll('"/', '"' + proxyPrefix) : route.body;
      response.writeHead(route.status, {'content-type': 'text/html', ...route.headers}).end(body);
      return;
    }
    const artifactPath = path === indexCheckPath ? 'index.html' : path;
    let body;
    if(artifactPath === 'mtproto-target.json' && options.targetBody !== undefined) {
      body = options.targetBody;
    } else if(options.missingAssetPaths?.has(artifactPath)) {
      response.writeHead(404).end();
      return;
    } else if(options.staleAssetUrls?.has(url.pathname + url.search)) {
      body = 'from another build';
    } else if(options.staleAssetPaths?.has(artifactPath)) {
      body = 'from another build';
    } else if(options.stalledAssetPaths?.has(artifactPath)) {
      response.writeHead(200, {'content-type': 'application/javascript'});
      response.flushHeaders();
      return;
    } else if(existsSync(join(root, artifactPath))) {
      body = readFileSync(join(root, artifactPath));
    } else {
      response.writeHead(404).end();
      return;
    }

    const contentType = path === indexCheckPath
      ? 'application/octet-stream'
      : artifactPath.endsWith('.js')
      ? 'application/javascript'
      : artifactPath.endsWith('.json')
        ? 'application/json'
        : 'text/html';
    if(options.rewriteHtml && contentType === 'text/html') {
      body = Buffer.from(body).toString('utf8').replaceAll('"/', '"' + proxyPrefix);
    }
    response.writeHead(200, {'content-type': contentType});
    response.end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');

  try {
    await callback('http://127.0.0.1:' + address.port + proxyPrefix, requests, acceptedEncodings, acceptedTypes);
  } finally {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
}

async function runSmoke(url, manifestPath, timeoutSeconds, extraEnv = {}) {
  const command = timeoutSeconds === undefined ? process.execPath : 'timeout';
  const args = timeoutSeconds === undefined ? [] : ['--kill-after=1s', timeoutSeconds + 's', process.execPath];
  args.push(
    smokeScript,
    url,
    sourceCommit,
    artifactDigest,
    manifestPath
  );
  const child = spawn(command, args, {env: {...process.env, ...extraEnv}});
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

test('uses the octet-stream index route only through the local Kubernetes service proxy', () => {
  assert.equal(
    deploymentAssetRequestPath('http://127.0.0.1:18080' + proxyPrefix, 'index.html'),
    proxyPrefix + indexCheckPath
  );
  assert.equal(deploymentAssetRequestPath('http://127.0.0.1:8080/', 'index.html'), '/');
  assert.equal(deploymentAssetRequestPath('https://web.example/', 'index.html'), '/');
});

test('scans query-bearing HTML entry and modulepreload scripts', () => {
  const artifact = createArtifact();
  try {
    writeFileSync(join(artifact.root, 'index.html'),
      '<link rel="modulepreload" href="/runtime.js?preload=1">' +
      '<script type="module" src="/app.js?v=1"></script>');
    writeFileSync(join(artifact.root, 'app.js'), 'import "./bootstrap.js";');
    writeFileSync(join(artifact.root, 'runtime.js'), 'import "./preloaded-child.js";');
    writeFileSync(join(artifact.root, 'preloaded-child.js'), 'export const value = true;');

    const manifest = createDeploymentAssetManifest({rootDirectory: artifact.root, sourceCommit, artifactDigest});
    const app = manifest.files.find((file) => file.path === 'app.js');
    const runtime = manifest.files.find((file) => file.path === 'runtime.js');

    assert.deepEqual(app.queries, ['?v=1']);
    assert.deepEqual(runtime.queries, ['?preload=1']);
    assert(manifest.files.some((file) => file.path === 'preloaded-child.js'));
    assert(manifest.files.some((file) => file.path === 'PrivateSignInCard-fixture.js'));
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
      assert.equal(requests.length, manifest.files.length + 6);
      assert(requests.every((path) => path.startsWith(proxyPrefix)));
      assert(requests.includes(proxyPrefix + 'mtproto-target.json?deploy=' + sourceCommit));
      assert(requests.includes(proxyPrefix + indexCheckPath));
      assert.equal(requests.filter((path) => path === proxyPrefix).length, 1);
      assert(requests.includes(proxyPrefix + 'app.js'));
      assert(!requests.includes(proxyPrefix + 'app.js?deploy=' + sourceCommit));
    });
  });
});

test('rejects a Turnstile route that serves the app shell instead', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /\/turnstile body differs from \/turnstile\.html/);
    }, {turnstileBody: '<div id="page-chats"></div>'});
  });
});

test('rejects a Turnstile route whose bytes differ from turnstile.html', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /\/turnstile body differs from \/turnstile\.html/);
    }, {turnstileBody: turnstileBody.replace('</main>', '<p>changed</p></main>')});
  });
});

test('accepts a Turnstile Cache-Control that the service proxy prefixes to no-store', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /routes verified/);
    }, {turnstileHeaders: {...turnstileHeaders, 'cache-control': 'no-cache, private, no-store'}});
  });
});

test('rejects a Turnstile Cache-Control without no-store', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /cache-control is "max-age=60", want no-store/);
    }, {turnstileHeaders: {...turnstileHeaders, 'cache-control': 'max-age=60'}});
  });
});

test('rejects a Turnstile route whose page is missing from the origin', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /\/turnstile\.html returned HTTP 404, expected 200/);
    }, {turnstilePageStatus: 404});
  });
});

test('rejects a Turnstile route that answers a non-200 status', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /\/turnstile returned HTTP 404, expected 200/);
    }, {turnstileStatus: 404});
  });
});

test('rejects a directory route that answers 403 instead of 404', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /\/assets\/ returned HTTP 403, expected 404/);
    }, {assetsStatus: 403});
  });
});

test('rejects a directory route whose 404 body differs from /', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /\/assets\/ body differs from \//);
    }, {assetsBody: 'directory listing'});
  });
});

test('rejects a Turnstile CSP that adds a source after frame-ancestors none', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /\/turnstile is missing the Turnstile security headers/);
    }, {turnstileHeaders: {...turnstileHeaders, 'content-security-policy': "default-src 'self'; frame-ancestors 'none' https://evil.example"}});
  });
});

test('rejects a Turnstile CSP whose first frame-ancestors is permissive', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /\/turnstile is missing the Turnstile security headers/);
    }, {turnstileHeaders: {...turnstileHeaders, 'content-security-policy': "default-src 'self'; frame-ancestors https://attacker.example; frame-ancestors 'none'"}});
  });
});

test('rejects a Turnstile CSP that repeats frame-ancestors none', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /\/turnstile is missing the Turnstile security headers/);
    }, {turnstileHeaders: {...turnstileHeaders, 'content-security-policy': "default-src 'self'; frame-ancestors 'none'; frame-ancestors 'none'"}});
  });
});

test('rejects a Turnstile CSP that differs from the CSP of turnstile.html', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /\/turnstile content-security-policy differs from \/turnstile\.html/);
    }, {turnstilePageHeaders: {...turnstileHeaders, 'content-security-policy': "default-src 'self'; frame-ancestors 'none'; frame-src 'self' https://challenges.cloudflare.com"}});
  });
});

test('rejects a Turnstile route that differs from turnstile.html only by a UTF-8 BOM', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /\/turnstile body differs from \/turnstile\.html/);
    }, {turnstileBody: '﻿' + turnstileBody});
  });
});

test('rejects a 404 route that differs from the root only by a UTF-8 BOM', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, new RegExp('\\/' + unknownProbePath + ' body differs from \\/'));
    }, {probeBody: '﻿' + readFileSync(join(root, 'index.html'), 'utf8')});
  });
});

test('rejects a Turnstile route without the baseline Cache-Control header', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /\/turnstile is missing the Turnstile security headers/);
    }, {turnstileHeaders: Object.fromEntries(Object.entries(turnstileHeaders).filter(([name]) => name !== 'cache-control'))});
  });
});

test('rejects a Turnstile route without its security headers', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /\/turnstile is missing the Turnstile security headers/);
    }, {turnstileHeaders: Object.fromEntries(Object.entries(turnstileHeaders).filter(([name]) => name !== 'cross-origin-opener-policy'))});
  });
});

test('rejects an unknown route that answers 200 instead of 404', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, new RegExp('\\/' + unknownProbePath + ' returned HTTP 200, expected 404'));
    }, {probeStatus: 200});
  });
});

test('accepts the unknown-path probe when devices.html ships, since /devices is then a page', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    writeFileSync(join(root, 'devices.html'), '<main>devices page</main>');
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.equal(result.status, 0, result.stderr);
    });
  });
});

test('accepts a web root that ships a page at the old fixed probe name', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    writeFileSync(join(root, 'no-such-route-probe.html'), '<main>page</main>');
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.equal(result.status, 0, result.stderr);
    });
  });
});

test('rejects an unknown route whose 404 body is not the app shell', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, new RegExp('\\/' + unknownProbePath + ' body differs from \\/'));
    }, {probeBody: 'not found'});
  });
});

test('checks index bytes through the service proxy without HTML rewriting', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url, requests, _acceptedEncodings, acceptedTypes) => {
      const result = await runSmoke(url, manifestPath);
      assert.equal(result.status, 0, result.stderr);
      assert(requests.includes(proxyPrefix + indexCheckPath));
      assert.equal(acceptedTypes[requests.indexOf(proxyPrefix + indexCheckPath)], 'application/octet-stream');
      assert.equal(result.stderr, '');
    }, {rewriteHtml: true});
  });
});

test('rejects stale index bytes from the octet-stream service proxy route', async () => {
  await withArtifact(async ({root, manifestPath}) => {
    await withOrigin(root, async (url) => {
      const result = await runSmoke(url, manifestPath);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /served asset index\.html differs from the published artifact/);
    }, {staleAssetPaths: new Set(['index.html'])});
  });
});

test('bypasses environment proxies for loopback smoke requests', async () => {
  await withArtifact(async ({root, manifest, manifestPath}) => {
    let proxyRequests = 0;
    const proxy = createServer((_request, response) => {
      proxyRequests += 1;
      response.writeHead(200, {'content-type': 'text/html'}).end('unexpected proxy response '.repeat(20));
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    const address = proxy.address();
    assert(address && typeof address === 'object');
    const proxyUrl = 'http://127.0.0.1:' + address.port;

    try {
      await withOrigin(root, async (url, requests, acceptedEncodings) => {
        const result = await runSmoke(url, manifestPath, 5, {
          NODE_OPTIONS: '--use-env-proxy',
          HTTP_PROXY: proxyUrl,
          http_proxy: proxyUrl,
          HTTPS_PROXY: proxyUrl,
          https_proxy: proxyUrl,
          NO_PROXY: '',
          no_proxy: ''
        });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(proxyRequests, 0);
        assert(acceptedEncodings.every((encoding) => encoding === 'identity'));
        assert.equal(requests.length, manifest.files.length + 6);
      });
    } finally {
      const closed = once(proxy, 'close');
      proxy.closeAllConnections();
      proxy.close();
      await closed;
    }
  });
});
