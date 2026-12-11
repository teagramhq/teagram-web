import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {
  compareRoutes,
  deriveRoutes,
  excludedReason,
  formatMismatch,
  pagesResponse
} from './static-route-parity.mjs';

function makeTree(files) {
  const root = mkdtempSync(join(tmpdir(), 'static-route-parity-'));
  for(const [path, contents] of Object.entries(files)) {
    mkdirSync(join(root, dirname(path)), {recursive: true});
    writeFileSync(join(root, path), contents);
  }
  return root;
}

const imageFiles = {
  'index.html': '<html>app</html>',
  'turnstile.html': '<html>turnstile</html>',
  'assets/app.js': 'console.log(1)',
  '.well-known/teagram-web/version.txt': 'retired version',
  'mtproto-target.json': '{}'
};

const pagesFiles = {
  'index.html': '<html>app</html>',
  'turnstile.html': '<html>turnstile</html>',
  '404.html': '<html>app</html>',
  'assets/app.js': 'console.log(1)',
  '.well-known/teagram-web/source-commit.txt': '0123456789012345678901234567890123456789\n',
  'docs/index.html': '<html>docs</html>'
};

test('derives the required route set from the built web root', () => {
  const routes = deriveRoutes(makeTree(imageFiles));

  for(const route of [
    '/',
    '/index.html',
    '/index',
    '/turnstile.html',
    '/turnstile',
    '/devices',
    '/devices/unknown/nested',
    '/assets/app.js',
    '/mtproto-target.json'
  ]) {
    assert.ok(routes.includes(route), `expected ${route} in ${routes.join(' ')}`);
  }
});

test('covers every .well-known file of the web root', () => {
  const routes = deriveRoutes(makeTree({...imageFiles, '.well-known/teagram-web/build.json': '{}'}));

  assert.ok(routes.includes('/.well-known/teagram-web/build.json'));
});

test('covers a new top-level page without editing the check', () => {
  const routes = deriveRoutes(makeTree({...imageFiles, 'about.html': '<html>about</html>'}));

  assert.ok(routes.includes('/about'));
  assert.ok(routes.includes('/about.html'));
});

test('excludes the routes Pages must never publish, with a reason', () => {
  const routes = deriveRoutes(makeTree({
    ...imageFiles,
    'healthz': 'ok',
    'invite.html': '<html>invite</html>'
  }));

  assert.equal(routes.includes('/healthz'), false);
  assert.equal(routes.includes('/invite.html'), false);
  assert.equal(routes.includes('/invite'), false);
  assert.equal(routes.includes('/.well-known/teagram-web/version.txt'), false);
  assert.equal(routes.includes('/.well-known/teagram-web/source-commit.txt'), false);
  for(const route of [
    '/healthz',
    '/invite',
    '/invite/x',
    '/invite.html',
    '/.well-known/teagram-web/version.txt',
    '/.well-known/telegram-web/version.txt',
    '/.well-known/teagram-web/source-commit.txt'
  ]) {
    assert.match(excludedReason(route), /\S/, `${route} needs a reason`);
  }
  assert.equal(excludedReason('/index'), null);
});

test('resolves a route like GitHub Pages: exact file, dir index, then path.html, else 404.html', () => {
  const pagesRoot = makeTree(pagesFiles);

  assert.deepEqual(pagesResponse(pagesRoot, '/'), {status: 200, file: 'index.html'});
  assert.deepEqual(pagesResponse(pagesRoot, '/index.html'), {status: 200, file: 'index.html'});
  assert.deepEqual(pagesResponse(pagesRoot, '/index'), {status: 200, file: 'index.html'});
  assert.deepEqual(pagesResponse(pagesRoot, '/turnstile'), {status: 200, file: 'turnstile.html'});
  assert.deepEqual(pagesResponse(pagesRoot, '/assets/app.js'), {status: 200, file: 'assets/app.js'});
  assert.deepEqual(pagesResponse(pagesRoot, '/docs'), {status: 200, file: 'docs/index.html'});
  assert.deepEqual(pagesResponse(pagesRoot, '/devices'), {status: 404, file: '404.html'});
  assert.deepEqual(pagesResponse(pagesRoot, '/devices/unknown/nested'), {status: 404, file: '404.html'});
});

test('names the route, both statuses and both digests on a mismatch', async() => {
  const pagesRoot = makeTree(pagesFiles);
  const k3s = new Map([
    ['/', {status: 200, body: Buffer.from('<html>app</html>')}],
    ['/index', {status: 404, body: Buffer.from('<html>app</html>')}],
    ['/turnstile', {status: 200, body: Buffer.from('<html>turnstile</html>')}]
  ]);

  const mismatches = await compareRoutes({
    routes: ['/', '/index', '/turnstile'],
    pagesRoot,
    fetchK3s: async(route) => k3s.get(route)
  });

  assert.equal(mismatches.length, 1);
  assert.equal(mismatches[0].route, '/index');
  assert.equal(mismatches[0].k3sStatus, 404);
  assert.equal(mismatches[0].pagesStatus, 200);
  assert.match(mismatches[0].k3sDigest, /^[0-9a-f]{64}$/);
  assert.match(mismatches[0].pagesDigest, /^[0-9a-f]{64}$/);
  assert.match(formatMismatch(mismatches[0]), /^route \/index: k3s HTTP 404 sha256:[0-9a-f]{64}, Pages HTTP 200 sha256:[0-9a-f]{64}$/);
});

test('reports a body difference even when both statuses match', async() => {
  const pagesRoot = makeTree(pagesFiles);
  const mismatches = await compareRoutes({
    routes: ['/turnstile'],
    pagesRoot,
    fetchK3s: async() => ({status: 200, body: Buffer.from('<html>app</html>')})
  });

  assert.equal(mismatches.length, 1);
  assert.equal(mismatches[0].k3sStatus, mismatches[0].pagesStatus);
  assert.notEqual(mismatches[0].k3sDigest, mismatches[0].pagesDigest);
});

test('reports no mismatch when every route answers alike', async() => {
  const pagesRoot = makeTree(pagesFiles);
  const mismatches = await compareRoutes({
    routes: ['/', '/index', '/devices'],
    pagesRoot,
    fetchK3s: async(route) => route === '/devices'
      ? {status: 404, body: Buffer.from('<html>app</html>')}
      : {status: 200, body: Buffer.from('<html>app</html>')}
  });

  assert.deepEqual(mismatches, []);
});
