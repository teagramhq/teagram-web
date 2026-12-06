import {EventEmitter} from 'node:events';
import {spawnSync} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import http, {createServer} from 'node:http';
import https from 'node:https';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {afterAll, describe, expect, it, vi} from 'vitest';
import {preparePagesSite} from '../.github/scripts/prepare-pages-site.mjs';
import {createDeploymentAssetManifest} from '../.github/scripts/deployment-assets.mjs';
import {RETIRED_VERSION_PATHS, SOURCE_COMMIT_PATH} from '../.github/scripts/pages-paths.mjs';
import {
  PAGES_HOST,
  PAGES_IPS,
  PAGES_TLS_HOST,
  RETIRED_VERSION_URLS,
  VERSION_PATH,
  requestBytes,
  requestText,
  verifyPagesOrigin
} from '../.github/scripts/verify-pages-origin.mjs';

const temporaryDirectories = [];
const sourceCommit = 'a'.repeat(40);
const artifactDigest = `sha256:${'b'.repeat(64)}`;

function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), 'teagram-pages-deployment-'));
  temporaryDirectories.push(directory);
  return directory;
}

function imageTree() {
  const source = join(temporaryDirectory(), 'image');
  mkdirSync(join(source, '.well-known', 'teagram-web'), {recursive: true});
  mkdirSync(join(source, '.well-known', 'telegram-web'), {recursive: true});
  writeFileSync(join(source, 'index.html'), '<!doctype html><main>web</main>');
  writeFileSync(join(source, '.well-known', 'teagram-web', 'version.txt'), '2.2 (676)\n');
  writeFileSync(join(source, '.well-known', 'telegram-web', 'version.txt'), 'retired\n');
  writeFileSync(join(source, '.well-known', 'teagram-web', 'client.json'), '{"clients":[]}\n');
  return source;
}

function deploymentAssetTree() {
  const root = join(temporaryDirectory(), 'web-artifact');
  mkdirSync(root, {recursive: true});
  const files = new Map([
    ['index.html', '<link rel="modulepreload" href="/runtime.js"><script type="module" src="/app.js"></script>'],
    ['mtproto-target.json', JSON.stringify({sourceCommit, artifactDigest})],
    ['app.js', 'import "./runtime.js"; import("./bootstrap.js");'],
    ['runtime.js', 'export const runtime = true;'],
    ['bootstrap.js', 'export const load = () => import("./PrivateSignInCard-fixture.js");'],
    ['PrivateSignInCard-fixture.js', 'export default "current build";'],
    ['sw-fixture.js', 'self.addEventListener("install", () => {});']
  ]);
  for(const [path, content] of files) writeFileSync(join(root, path), content);
  return {
    root,
    manifest: createDeploymentAssetManifest({rootDirectory: root, sourceCommit, artifactDigest})
  };
}

function servedAsset(options, artifact, staleIp, stalePath) {
  const path = new URL(options.path, 'https://' + PAGES_HOST).pathname.slice(1) || 'index.html';
  if(options.ip === staleIp && path === stalePath) {
    return {
      status: 200,
      bytes: Buffer.from('from another build'),
      contentType: 'application/javascript'
    };
  }
  const bytes = readFileSync(join(artifact.root, path));
  return {
    status: 200,
    bytes,
    contentType: path.endsWith('.js') ? 'application/javascript' : 'text/html'
  };
}

afterAll(() => {
  for(const directory of temporaryDirectories) rmSync(directory, {recursive: true, force: true});
});

describe('requestText', () => {
  it('connects to a pinned IPv4 address through a local HTTP server', async() => {
    const server = createServer((_request, response) => response.end('pinned response\n'));
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });

    try {
      const result = await requestText({
        protocol: 'http:', host: PAGES_HOST, ip: '127.0.0.1', port: server.address().port,
        path: '/probe', timeoutMs: 1000
      });
      expect(result).toEqual({status: 200, body: 'pinned response\n'});
    } finally {
      await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  });

  it('uses the Pages certificate hostname for TLS and keeps the custom Host header', async() => {
    let requestOptions;
    const request = new EventEmitter();
    request.setTimeout = () => {};
    request.destroy = () => {};
    const get = vi.spyOn(https, 'get').mockImplementation((options) => {
      requestOptions = options;
      process.nextTick(() => request.emit('error', Object.assign(new Error('probe complete'), {code: 'PROBE'})));
      return request;
    });

    try {
      await expect(requestBytes({
        protocol: 'https:', host: PAGES_HOST, ip: '127.0.0.1', servername: PAGES_TLS_HOST,
        path: '/probe', timeoutMs: 1000
      })).rejects.toMatchObject({code: 'PROBE'});
      expect(requestOptions).toMatchObject({
        hostname: PAGES_HOST,
        servername: PAGES_TLS_HOST,
        headers: {host: PAGES_HOST}
      });
    } finally {
      get.mockRestore();
    }
  });

  it('rejects when a response closes after headers before its body completes', async() => {
    const server = createServer((_request, response) => {
      response.writeHead(200, {'content-type': 'text/plain'});
      response.flushHeaders();
      response.socket.destroy();
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });

    try {
      await expect(requestText({
        protocol: 'http:', host: PAGES_HOST, ip: '127.0.0.1', port: server.address().port,
        path: '/probe', timeoutMs: 1000
      })).rejects.toMatchObject({code: 'ECONNRESET'});
    } finally {
      await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  });

  it('rejects when a response stalls after headers past the request timeout', async() => {
    const server = createServer((_request, response) => {
      response.writeHead(200, {'content-length': '100', 'content-type': 'text/plain'});
      response.flushHeaders();
      response.write('partial');
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });

    try {
      await expect(requestBytes({
        protocol: 'http:', host: PAGES_HOST, ip: '127.0.0.1', port: server.address().port,
        path: '/stall', timeoutMs: 50
      })).rejects.toMatchObject({
        code: expect.stringMatching(/^(ETIMEDOUT|ECONNRESET)$/)
      });
    } finally {
      server.closeAllConnections();
      await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  });

  it('rejects when a response closes without an error before completion', async() => {
    const response = new EventEmitter();
    response.complete = false;
    const request = new EventEmitter();
    request.setTimeout = () => {};
    request.destroy = (error) => {
      if(error) process.nextTick(() => request.emit('error', error));
    };
    const get = vi.spyOn(http, 'get').mockImplementation((_options, onResponse) => {
      process.nextTick(() => {
        onResponse(response);
        process.nextTick(() => response.emit('close'));
      });
      return request;
    });

    try {
      const result = await Promise.race([
        requestBytes({
          protocol: 'http:', host: PAGES_HOST, ip: '127.0.0.1', path: '/probe', timeoutMs: 200
        }).then(() => null, (error) => error),
        new Promise((resolve) => setTimeout(() => resolve(null), 20))
      ]);
      expect(result).toMatchObject({code: 'ECONNRESET'});
    } finally {
      get.mockRestore();
    }
  });

  it('rejects on timeout when destroying the request emits no transport events', async() => {
    const response = new EventEmitter();
    response.statusCode = 200;
    response.headers = {};
    response.complete = false;
    const request = new EventEmitter();
    request.setTimeout = () => {};
    request.destroy = vi.fn();
    const get = vi.spyOn(http, 'get').mockImplementation((_options, onResponse) => {
      process.nextTick(() => onResponse(response));
      return request;
    });

    try {
      const result = await Promise.race([
        requestBytes({
          protocol: 'http:', host: PAGES_HOST, ip: '127.0.0.1', path: '/stall', timeoutMs: 10
        }).then(() => null, (error) => error),
        new Promise((resolve) => setTimeout(() => resolve(null), 100))
      ]);
      expect(result).toMatchObject({code: 'ETIMEDOUT'});
      expect(request.destroy).toHaveBeenCalledOnce();
    } finally {
      get.mockRestore();
    }
  });
});

describe('verify-pages-origin CLI', () => {
  it('fails when origin response stalls after headers', () => {
    const directory = temporaryDirectory();
    const preload = join(directory, 'hang-request.mjs');
    const manifest = join(directory, 'asset-manifest.json');
    writeFileSync(preload, [
      'import {EventEmitter} from "node:events";',
      'import https from "node:https";',
      'https.get = (_options, onResponse) => {',
      '  const request = new EventEmitter();',
      '  request.setTimeout = () => {};',
      '  request.destroy = () => {};',
      '  const response = new EventEmitter();',
      '  response.statusCode = 200;',
      '  response.headers = {"content-type": "text/plain"};',
      '  response.complete = false;',
      '  process.nextTick(() => onResponse(response));',
      '  return request;',
      '};',
      ''
    ].join('\n'));
    writeFileSync(manifest, '{}\n');

    const result = spawnSync(process.execPath, [
      '--import', preload,
      join(process.cwd(), '.github/scripts/verify-pages-origin.mjs'),
      'verify', '--origin', 'pages', '--commit', sourceCommit,
      '--asset-manifest', manifest, '--timeout-seconds', '0.05'
    ], {encoding: 'utf8', timeout: 5000});

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
  });

  it('does not silently skip a symlinked entry point', () => {
    const script = join(temporaryDirectory(), 'verify-pages-origin.mjs');
    symlinkSync(join(process.cwd(), '.github/scripts/verify-pages-origin.mjs'), script);

    const result = spawnSync(process.execPath, [script], {encoding: 'utf8', timeout: 5000});

    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/usage: verify-pages-origin\.mjs verify/);
    expect(result.stdout).toBe('');
  });
});

describe('preparePagesSite', () => {
  it('generates the app 404, omits retired paths, and preserves other hidden files', () => {
    const source = imageTree();
    const output = join(temporaryDirectory(), 'site');
    const result = preparePagesSite({sourceDirectory: source, outputDirectory: output, sourceCommit});

    expect(readFileSync(join(output, '404.html'))).toEqual(readFileSync(join(source, 'index.html')));
    expect(readFileSync(join(output, SOURCE_COMMIT_PATH), 'utf8')).toBe(`${sourceCommit}\n`);
    expect(readFileSync(join(output, '.well-known', 'teagram-web', 'client.json'), 'utf8')).toBe('{"clients":[]}\n');
    expect(result.imageTreeSha256).not.toBe(result.preservedTreeSha256);
    expect(result.pagesFiles).toContain('.well-known/teagram-web/client.json');
    expect(result.pagesFiles).toContain(SOURCE_COMMIT_PATH);
    expect(result.pagesFiles).toContain('404.html');
    expect(result.pagesFiles).not.toContain(RETIRED_VERSION_PATHS[0].slice(1));
    expect(result.pagesFiles).not.toContain(RETIRED_VERSION_PATHS[1].slice(1));
    expect(result.pagesFiles).not.toContain('healthz');
    expect(result.pagesFiles).not.toContain('invite');
    expect(result.pagesFiles).not.toContain('invite.html');
    expect(result.pagesFiles).not.toContain('invite/index.html');
    expect(result.pagesFiles).toHaveLength(result.imageFiles.length);
  });

  it('rejects symlinks before creating the Pages output', () => {
    const source = imageTree();
    const output = join(temporaryDirectory(), 'site');
    symlinkSync('index.html', join(source, 'linked-index.html'));

    expect(() => preparePagesSite({sourceDirectory: source, outputDirectory: output, sourceCommit}))
      .toThrow(/symlink/);
  });

  it.each(['healthz', 'invite', 'invite.html', 'invite/index.html'])('rejects an image route file at %s', (routePath) => {
    const source = imageTree();
    const output = join(temporaryDirectory(), 'site');
    const routeFile = join(source, routePath);
    mkdirSync(dirname(routeFile), {recursive: true});
    writeFileSync(routeFile, 'static route');

    expect(() => preparePagesSite({sourceDirectory: source, outputDirectory: output, sourceCommit}))
      .toThrow(/must not be published as a Pages route/);
  });
});

describe('verifyPagesOrigin', () => {
  it('fails closed on a pinned Pages certificate mismatch in K3s mode', async() => {
    const artifact = deploymentAssetTree();
    const requests = [];
    const assetRequests = [];
    let time = 0;
    await expect(verifyPagesOrigin({
      origin: 'k3s',
      sourceCommit,
      assetManifest: artifact.manifest,
      request: async(options) => {
        requests.push(options);
        if(options.protocol === 'https:') {
          throw Object.assign(new Error('certificate hostname mismatch'), {code: 'ERR_TLS_CERT_ALTNAME_INVALID'});
        }
        return options.path.startsWith(VERSION_PATH)
          ? {status: 200, body: `${sourceCommit}\n`}
          : {status: 404, body: ''};
      },
      requestAsset: async(options) => {
        assetRequests.push(options);
        return servedAsset(options, artifact);
      },
      now: () => time,
      sleep: async(duration) => { time += duration; },
      timeoutMs: 10,
      pollIntervalMs: 5
    })).rejects.toThrow(`direct Pages origin check failed: ERR_TLS_CERT_ALTNAME_INVALID at ${PAGES_IPS[0]}`);

    expect(new Set(requests.map(({ip}) => ip))).toEqual(new Set(PAGES_IPS));
    expect(requests.every(({protocol, host, servername}) =>
      protocol === 'https:' && host === PAGES_HOST && servername === PAGES_TLS_HOST
    )).toBe(true);
    expect(assetRequests).toHaveLength(0);
  });

  it('continues pinned checks when a timed-out request emits no transport events', async() => {
    const artifact = deploymentAssetTree();
    const requests = [];
    const timedOutIp = PAGES_IPS[0];
    let stallNextRequest = false;
    let stalledRequest = false;
    let time = 0;
    const get = vi.spyOn(https, 'get').mockImplementation((options, onResponse) => {
      const request = new EventEmitter();
      request.setTimeout = () => {};
      request.destroy = () => {};
      if(stallNextRequest) {
        stallNextRequest = false;
        stalledRequest = true;
        const response = new EventEmitter();
        response.statusCode = 200;
        response.headers = {'content-type': 'text/plain'};
        response.complete = false;
        process.nextTick(() => onResponse(response));
        return request;
      }

      const isVersionPath = options.path.startsWith(VERSION_PATH);
      const response = new EventEmitter();
      response.statusCode = isVersionPath ? 200 : 404;
      response.headers = {'content-type': 'text/plain'};
      response.complete = true;
      process.nextTick(() => {
        onResponse(response);
        process.nextTick(() => {
          if(isVersionPath) response.emit('data', Buffer.from(`${sourceCommit}\n`));
          response.emit('end');
        });
      });
      return request;
    });

    let timeoutGuard;
    try {
      const result = await Promise.race([
        verifyPagesOrigin({
          origin: 'k3s',
          sourceCommit,
          assetManifest: artifact.manifest,
          request: async(options) => {
            requests.push(options);
            if(!stalledRequest && options.ip === timedOutIp && options.path.startsWith(VERSION_PATH)) {
              stallNextRequest = true;
            }
            return requestText(options);
          },
          requestAsset: async(options) => servedAsset(options, artifact),
          now: () => time,
          sleep: async(duration) => { time += duration; },
          timeoutMs: 100,
          pollIntervalMs: 10,
          requestTimeoutMs: 10
        }).then((result) => result, (error) => error),
        new Promise((resolve) => {
          timeoutGuard = setTimeout(() => resolve(null), 500);
        })
      ]);
      expect(result).toMatchObject({routes: expect.any(Array)});
      expect(result.routes.map(({ip}) => ip)).toEqual(PAGES_IPS);
      expect(stalledRequest).toBe(true);
      expect(requests.filter(({ip, path}) => ip === timedOutIp && path.startsWith(VERSION_PATH))).toHaveLength(2);
    } finally {
      clearTimeout(timeoutGuard);
      get.mockRestore();
    }
  });

  it('compares public Pages assets and every pinned IP over HTTPS', async() => {
    const artifact = deploymentAssetTree();
    const requests = [];
    const assetRequests = [];
    let time = 0;
    const result = await verifyPagesOrigin({
      origin: 'pages',
      sourceCommit,
      assetManifest: artifact.manifest,
      request: async(options) => {
        requests.push(options);
        return options.path.startsWith(VERSION_PATH)
          ? {status: 200, body: `${sourceCommit}\n`}
          : {status: 404, body: ''};
      },
      requestAsset: async(options) => {
        assetRequests.push(options);
        return servedAsset(options, artifact);
      },
      now: () => time,
      sleep: async(duration) => { time += duration; },
      timeoutMs: 1000
    });

    expect(result).toEqual({routes: PAGES_IPS.map((ip) => ({transport: 'https', ip}))});
    expect(requests).toEqual([
      {protocol: 'https:', host: PAGES_HOST, path: `${VERSION_PATH}?deploy=${sourceCommit}`, timeoutMs: 1000},
      ...RETIRED_VERSION_URLS.map((path) => ({
        protocol: 'https:', host: PAGES_HOST, path: `${path}?deploy=${sourceCommit}`, timeoutMs: 1000,
        maxResponseBytes: 65536
      })),
      ...PAGES_IPS.flatMap((ip) => [
        {
          protocol: 'https:', host: PAGES_HOST, ip, servername: PAGES_TLS_HOST,
          path: `${VERSION_PATH}?deploy=${sourceCommit}`, timeoutMs: 1000
        },
        ...RETIRED_VERSION_URLS.map((path) => ({
          protocol: 'https:', host: PAGES_HOST, ip, servername: PAGES_TLS_HOST,
          path: `${path}?deploy=${sourceCommit}`, timeoutMs: 1000,
          maxResponseBytes: 65536
        }))
      ])
    ]);
    expect(assetRequests.map(({protocol, host, ip, servername}) => [protocol, host, ip, servername])).toEqual([
      ...artifact.manifest.files.map(() => ['https:', PAGES_HOST, undefined, undefined]),
      ...PAGES_IPS.flatMap((ip) => artifact.manifest.files.map(() => ['https:', PAGES_HOST, ip, PAGES_TLS_HOST]))
    ]);
  });

  it('fails when the public Pages hostname serves a stale asset but every pinned IP matches', async() => {
    const artifact = deploymentAssetTree();
    const assetRequests = [];
    const stalePath = 'PrivateSignInCard-fixture.js';
    let time = 0;
    await expect(verifyPagesOrigin({
      origin: 'pages',
      sourceCommit,
      assetManifest: artifact.manifest,
      request: async(options) => options.path.startsWith(VERSION_PATH)
        ? {status: 200, body: `${sourceCommit}\n`}
        : {status: 404, body: ''},
      requestAsset: async(options) => {
        assetRequests.push(options);
        const path = new URL(options.path, 'https://' + PAGES_HOST).pathname.slice(1) || 'index.html';
        if(!options.ip && path === stalePath) {
          return {
            status: 200,
            bytes: Buffer.from('from another public Pages build'),
            contentType: 'application/javascript'
          };
        }
        return servedAsset(options, artifact);
      },
      now: () => time,
      sleep: async(duration) => { time += duration; },
      timeoutMs: 1,
      pollIntervalMs: 1
    })).rejects.toThrow(
      `version and asset check timed out for ${sourceCommit} (public Pages origin check failed: ` +
      `[deployment-assets] served asset ${stalePath} differs from the published artifact)`
    );

    expect(new Set(assetRequests.filter(({ip}) => ip).map(({ip}) => ip))).toEqual(new Set(PAGES_IPS));
  });

  it('fails when any pinned Pages IP has a stale source marker', async() => {
    const artifact = deploymentAssetTree();
    const requests = [];
    const staleIp = PAGES_IPS.at(-1);
    const staleCommit = 'b'.repeat(40);
    let time = 0;
    await expect(verifyPagesOrigin({
      origin: 'pages',
      sourceCommit,
      assetManifest: artifact.manifest,
      request: async(options) => {
        requests.push(options);
        if(options.path.startsWith(VERSION_PATH)) {
          return {status: 200, body: `${options.ip === staleIp ? staleCommit : sourceCommit}\n`};
        }
        return {status: 404, body: ''};
      },
      requestAsset: async(options) => servedAsset(options, artifact),
      now: () => time,
      sleep: async(duration) => { time += duration; },
      timeoutMs: 10,
      pollIntervalMs: 10
    })).rejects.toThrow(`direct Pages origin check failed: HTTP 200 at ${staleIp}`);

    expect(requests[0]).toMatchObject({
      protocol: 'https:', host: PAGES_HOST, path: `${VERSION_PATH}?deploy=${sourceCommit}`, timeoutMs: 10
    });
    const pinnedRequests = requests.filter(({ip}) => ip);
    expect(new Set(pinnedRequests.map(({ip}) => ip))).toEqual(new Set(PAGES_IPS));
    expect(pinnedRequests.every(({protocol, host}) => protocol === 'https:' && host === PAGES_HOST)).toBe(true);
    expect(requests.every(({protocol}) => protocol === 'https:')).toBe(true);
  });

  it('rejects a stale PrivateSignInCard response from any pinned Pages IP', async() => {
    const artifact = deploymentAssetTree();
    const staleIp = PAGES_IPS[1];
    const stalePath = 'PrivateSignInCard-fixture.js';
    const assetRequests = [];
    let time = 0;
    await expect(verifyPagesOrigin({
      origin: 'pages',
      sourceCommit,
      assetManifest: artifact.manifest,
      request: async(options) => options.path.startsWith(VERSION_PATH)
        ? {status: 200, body: `${sourceCommit}\n`}
        : {status: 404, body: ''},
      requestAsset: async(options) => {
        assetRequests.push(options);
        return servedAsset(options, artifact, staleIp, stalePath);
      },
      now: () => time,
      sleep: async(duration) => { time += duration; },
      timeoutMs: 10,
      pollIntervalMs: 10
    })).rejects.toThrow(
      `direct Pages origin check failed: asset verification failed at ${staleIp}: ` +
      `[deployment-assets] served asset ${stalePath} differs from the published artifact`
    );

    expect(new Set(assetRequests.map(({ip}) => ip))).toEqual(new Set([undefined, ...PAGES_IPS]));
  });

  it('fails unless both retired version paths return 404', async() => {
    const artifact = deploymentAssetTree();
    const requests = [];
    let time = 0;
    await expect(verifyPagesOrigin({
      origin: 'pages',
      sourceCommit,
      assetManifest: artifact.manifest,
      request: async(options) => {
        requests.push(options);
        return options.path.startsWith(VERSION_PATH)
          ? {status: 200, body: `${sourceCommit}\n`}
          : {status: 200, body: '<!doctype html><main>web</main>'};
      },
      requestAsset: async(options) => servedAsset(options, artifact),
      now: () => time,
      sleep: async(duration) => { time += duration; },
      timeoutMs: 10,
      pollIntervalMs: 10
    })).rejects.toThrow(`direct Pages origin check failed: ${RETIRED_VERSION_URLS[0]} returned HTTP 200 at ${PAGES_IPS[0]}`);

    expect(requests[0].path).toBe(`${VERSION_PATH}?deploy=${sourceCommit}`);
    expect(requests[1].path).toBe(`${RETIRED_VERSION_URLS[0]}?deploy=${sourceCommit}`);
  });

  it('fails closed on Pages certificate errors', async() => {
    const artifact = deploymentAssetTree();
    const requests = [];
    let time = 0;
    await expect(verifyPagesOrigin({
      origin: 'pages',
      sourceCommit,
      assetManifest: artifact.manifest,
      request: async(options) => {
        requests.push(options);
        throw Object.assign(new Error('certificate hostname mismatch'), {code: 'ERR_TLS_CERT_ALTNAME_INVALID'});
      },
      requestAsset: async(options) => servedAsset(options, artifact),
      now: () => time,
      sleep: async(duration) => { time += duration; },
      timeoutMs: 10,
      pollIntervalMs: 5
    })).rejects.toThrow(/timed out/);

    expect(requests.every((request) => request.protocol === 'https:')).toBe(true);
    expect(requests[0].ip).toBeUndefined();
    expect(new Set(requests.filter(({ip}) => ip).map(({ip}) => ip))).toEqual(new Set(PAGES_IPS));
  });

  it('preserves unexpected errors from Pages requests', async() => {
    const artifact = deploymentAssetTree();
    await expect(verifyPagesOrigin({
      origin: 'pages',
      sourceCommit,
      assetManifest: artifact.manifest,
      request: async() => { throw new Error('unexpected verifier bug'); },
      now: () => 0,
      timeoutMs: 1000
    })).rejects.toThrow('unexpected verifier bug');
  });

  it('preserves unexpected errors from Pages asset requests', async() => {
    const artifact = deploymentAssetTree();
    const requests = [];
    await expect(verifyPagesOrigin({
      origin: 'pages',
      sourceCommit,
      assetManifest: artifact.manifest,
      request: async(options) => {
        requests.push(options);
        return options.path.startsWith(VERSION_PATH)
          ? {status: 200, body: `${sourceCommit}\n`}
          : {status: 404, body: ''};
      },
      requestAsset: async() => { throw new Error('unexpected asset request implementation failure'); },
      now: () => 0,
      timeoutMs: 1000
    })).rejects.toThrow('unexpected asset request implementation failure');

    expect(requests.every(({ip}) => ip === undefined)).toBe(true);
  });

  it('rejects a matching response that arrives after the verification deadline', async() => {
    const artifact = deploymentAssetTree();
    const requests = [];
    let time = 0;
    await expect(verifyPagesOrigin({
      origin: 'pages',
      sourceCommit,
      assetManifest: artifact.manifest,
      request: async(options) => {
        requests.push(options);
        if(requests.length === 1) return {status: 404, body: 'not ready'};
        time = 11;
        return {status: 200, body: `${sourceCommit}\n`};
      },
      requestAsset: async(options) => servedAsset(options, artifact),
      now: () => time,
      sleep: async(duration) => { time += duration; },
      timeoutMs: 10,
      pollIntervalMs: 9,
      requestTimeoutMs: 100
    })).rejects.toThrow(/check timed out/);

    expect(requests).toHaveLength(2);
    expect(requests[0].timeoutMs).toBe(10);
    expect(requests[1].timeoutMs).toBe(10);
  });
});
