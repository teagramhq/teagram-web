import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {
  compareRoutes,
  deriveRoutes,
  excludedReason,
  formatMismatch,
  k3sRouteUrl,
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
  const routes = deriveRoutes(makeTree(imageFiles), makeTree(pagesFiles));

  for(const route of [
    '/',
    '/index.html',
    '/index',
    '/turnstile.html',
    '/turnstile',
    '/assets/app.js',
    '/mtproto-target.json'
  ]) {
    assert.ok(routes.includes(route), `expected ${route} in ${routes.join(' ')}`);
  }
});

test('probes two unknown paths that Pages answers with 404 in the prepared tree', () => {
  const pagesRoot = makeTree(pagesFiles);
  const probes = deriveRoutes(makeTree(imageFiles), pagesRoot)
    .filter((route) => pagesResponse(pagesRoot, route).status === 404);

  assert.ok(probes.some((route) => route.split('/').length === 2), `expected a top-level 404 probe in ${probes.join(' ')}`);
  assert.ok(probes.some((route) => route.split('/').length === 4), `expected a nested 404 probe in ${probes.join(' ')}`);
});

test('skips a probe name that a Pages file takes, and probes the next free name', () => {
  const pagesRoot = makeTree({...pagesFiles, 'unknown-page.html': '<html>taken</html>'});
  const routes = deriveRoutes(makeTree({...imageFiles, 'unknown-page.html': '<html>taken</html>'}), pagesRoot);

  assert.ok(routes.includes('/unknown-page'), 'the real page is still checked');
  assert.equal(pagesResponse(pagesRoot, '/unknown-page').status, 200);
  assert.ok(routes.includes('/missing-page'), `expected the next free probe in ${routes.join(' ')}`);
  assert.equal(pagesResponse(pagesRoot, '/missing-page').status, 404);
  assert.ok(
    routes.some((route) => route.split('/').length === 4 && pagesResponse(pagesRoot, route).status === 404),
    `expected a nested 404 probe in ${routes.join(' ')}`
  );
});

test('fails when every unknown probe name is taken by a Pages file', () => {
  const taken = Object.fromEntries(
    ['unknown-page', 'missing-page', 'absent-page', 'gone-page'].map((name) => [`${name}.html`, '<html>taken</html>'])
  );

  assert.throws(
    () => deriveRoutes(makeTree({...imageFiles, ...taken}), makeTree({...pagesFiles, ...taken})),
    /no unknown probe path is free of Pages files/
  );
});

test('compares a route that only the Pages tree publishes', () => {
  const routes = deriveRoutes(makeTree(imageFiles), makeTree({...pagesFiles, 'extra.html': '<html>extra</html>'}));

  assert.ok(routes.includes('/extra'), `expected /extra in ${routes.join(' ')}`);
  assert.ok(routes.includes('/extra.html'), `expected /extra.html in ${routes.join(' ')}`);
});

test('excludes the Pages-generated 404.html route with a reason, since its body is probed at 404', () => {
  const routes = deriveRoutes(makeTree(imageFiles), makeTree(pagesFiles));

  assert.equal(routes.includes('/404.html'), false);
  assert.equal(routes.includes('/404'), false);
  assert.match(excludedReason('/404.html'), /\S/);
  assert.match(excludedReason('/404'), /\S/);
  assert.equal(excludedReason('/devices'), null);
});

test('covers a nested directory index by its directory route', () => {
  const routes = deriveRoutes(makeTree({...imageFiles, 'docs/index.html': '<html>docs</html>'}), makeTree(pagesFiles));

  assert.ok(routes.includes('/docs'), `expected /docs in ${routes.join(' ')}`);
  assert.ok(routes.includes('/docs/index.html'));
  assert.ok(routes.includes('/docs/index'));
});

test('compares a nested directory route found by discovery', async() => {
  const pagesRoot = makeTree(pagesFiles);
  const routes = deriveRoutes(makeTree({...imageFiles, 'docs/index.html': '<html>docs</html>'}), pagesRoot);
  const mismatches = await compareRoutes({
    routes,
    pagesRoot,
    fetchK3s: async(route) => route === '/docs'
      ? {status: 404, body: Buffer.from('<html>app</html>')}
      : {status: pagesResponse(pagesRoot, route).status, body: readFileSync(join(pagesRoot, pagesResponse(pagesRoot, route).file))}
  });

  assert.deepEqual(mismatches.map((mismatch) => mismatch.route), ['/docs']);
});

test('covers every .well-known file of the web root', () => {
  const routes = deriveRoutes(makeTree({...imageFiles, '.well-known/teagram-web/build.json': '{}'}), makeTree(pagesFiles));

  assert.ok(routes.includes('/.well-known/teagram-web/build.json'));
});

test('covers a new top-level page without editing the check', () => {
  const routes = deriveRoutes(makeTree({...imageFiles, 'about.html': '<html>about</html>'}), makeTree(pagesFiles));

  assert.ok(routes.includes('/about'));
  assert.ok(routes.includes('/about.html'));
});

test('excludes the routes Pages must never publish, with a reason', () => {
  const routes = deriveRoutes(makeTree({
    ...imageFiles,
    'healthz': 'ok',
    'invite.html': '<html>invite</html>'
  }), makeTree(pagesFiles));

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

test('rejects a Pages tree that answers /healthz, so the exclusion cannot hide a k3s mismatch', () => {
  for(const file of ['healthz.html', 'healthz/index.html']) {
    assert.throws(
      () => deriveRoutes(makeTree({...imageFiles, [file]: 'ok'}), makeTree({...pagesFiles, [file]: 'ok'})),
      /\/healthz/,
      `${file} publishes /healthz`
    );
  }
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

test('requests a route with its path characters percent-encoded', () => {
  const base = 'http://127.0.0.1:18080/';

  assert.equal(k3sRouteUrl(base, '/release#notes.html').pathname, '/release%23notes.html');
  assert.equal(k3sRouteUrl(base, '/release#notes.html').hash, '');
  assert.equal(k3sRouteUrl(base, '/what?x.html').pathname, '/what%3Fx.html');
  assert.equal(k3sRouteUrl(base, '/what?x.html').search, '');
  assert.equal(k3sRouteUrl(base, '/100%.html').pathname, '/100%25.html');
  assert.equal(k3sRouteUrl(base, '/docs/a#b/c.html').pathname, '/docs/a%23b/c.html');
  assert.equal(k3sRouteUrl(base, '/turnstile').pathname, '/turnstile');
});

test('compares a route whose file name holds a URL delimiter against its own file', async() => {
  const pagesRoot = makeTree({'release#notes.html': '<html>notes</html>'});
  const routes = deriveRoutes(pagesRoot, pagesRoot);
  assert.ok(routes.includes('/release#notes.html'));

  const requested = [];
  const mismatches = await compareRoutes({
    routes: ['/release#notes.html'],
    pagesRoot,
    fetchK3s: async(route) => {
      requested.push(k3sRouteUrl('http://127.0.0.1:18080/', route).pathname);
      return {status: 200, body: Buffer.from('<html>notes</html>')};
    }
  });

  assert.deepEqual(requested, ['/release%23notes.html']);
  assert.deepEqual(mismatches, []);
});
