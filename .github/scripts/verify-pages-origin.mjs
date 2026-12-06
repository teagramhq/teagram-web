import http from 'node:http';
import https from 'node:https';
import {lstatSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {verifyDeploymentAssetManifest} from './deployment-assets.mjs';
import {RETIRED_VERSION_URLS} from './pages-paths.mjs';

export const PAGES_HOST = 'web.teagram.io';
// GitHub serves the organization certificate; the Host header still selects the custom domain.
export const PAGES_TLS_HOST = 'teagramhq.github.io';
export const VERSION_PATH = '/.well-known/teagram-web/source-commit.txt';
export {RETIRED_VERSION_URLS};
// These are GitHub Pages' documented IPv4 targets. Pinned requests verify the
// Pages origin directly instead of following public DNS to the active origin.
export const PAGES_IPS = [
  '185.199.108.153',
  '185.199.109.153',
  '185.199.110.153',
  '185.199.111.153'
];

const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const CERTIFICATE_NOT_READY = 'ERR_TLS_CERT_ALTNAME_INVALID';
const MAX_PAGE_ASSET_BYTES = 25000000;

function fail(message) {
  throw new Error(`[pages] ${message}`);
}

export function requestBytes({
  protocol,
  host,
  ip,
  port,
  path,
  timeoutMs,
  servername,
  maxResponseBytes = MAX_PAGE_ASSET_BYTES
}) {
  if(!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return Promise.reject(Object.assign(new Error('version request timed out'), {code: 'ETIMEDOUT'}));
  }

  const client = protocol === 'https:' ? https : http;
  const options = {
    protocol,
    hostname: host,
    port: port ?? (protocol === 'https:' ? 443 : 80),
    path,
    method: 'GET',
    agent: false,
    headers: {
      accept: 'text/plain',
      'cache-control': 'no-cache, no-store',
      pragma: 'no-cache'
    }
  };
  if(servername && protocol === 'https:') {
    options.servername = servername;
    options.headers.host = host;
  }
  if(ip) {
    options.family = 4;
    options.lookup = (_hostname, _options, callback) => callback(null, ip, 4);
  }

  return new Promise((resolveResponse, rejectResponse) => {
    let deadlineTimer;
    let settled = false;
    const finish = (handler, value) => {
      if(settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      handler(value);
    };
    const request = client.get(options, (response) => {
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if(size > maxResponseBytes) {
          request.destroy(Object.assign(new Error('Pages response is too large'), {code: 'ERR_RESPONSE_TOO_LARGE'}));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => finish(resolveResponse, {
        status: response.statusCode,
        bytes: Buffer.concat(chunks),
        contentType: response.headers['content-type'] || ''
      }));
      response.on('aborted', () => finish(rejectResponse, Object.assign(
        new Error('response ended before the message completed'), {code: 'ECONNRESET'}
      )));
      response.on('error', (error) => finish(rejectResponse, error));
    });
    const timeoutError = Object.assign(new Error('version request timed out'), {code: 'ETIMEDOUT'});
    deadlineTimer = setTimeout(() => {
      request.destroy(timeoutError);
    }, timeoutMs);
    request.setTimeout(timeoutMs, () => {
      request.destroy(timeoutError);
    });
    request.on('error', (error) => finish(rejectResponse, error));
  });
}

export async function requestText(options) {
  const response = await requestBytes({
    ...options,
    maxResponseBytes: options.maxResponseBytes ?? 4096
  });
  return {
    status: response.status,
    body: response.bytes.toString('utf8')
  };
}

function isCertificateNotReady(error) {
  return error?.code === CERTIFICATE_NOT_READY;
}

function responseMatches(response, sourceCommit) {
  if(response?.status !== 200 || typeof response.body !== 'string') return false;
  return response.body.replace(/\r?\n$/, '') === sourceCommit;
}

function requestPath(sourceCommit) {
  return `${VERSION_PATH}?deploy=${sourceCommit}`;
}

async function retiredVersionPathFailure({protocol, host, ip, sourceCommit, request, timeoutMs, servername}) {
  for(const path of RETIRED_VERSION_URLS) {
    let response;
    try {
      response = await request({
        protocol, host, ip, path: `${path}?deploy=${sourceCommit}`, timeoutMs,
        maxResponseBytes: 65536,
        ...(servername ? {servername} : {})
      });
    } catch(error) {
      return `${path}: ${errorLabel(error)}`;
    }
    if(response?.status !== 404) return `${path} returned HTTP ${response?.status ?? 'unknown'}`;
  }
  return null;
}

function errorLabel(error) {
  if(error?.code === 'ERR_DEPLOYMENT_ASSET_RESPONSE' && typeof error?.message === 'string') {
    return error.message;
  }
  if(typeof error?.code === 'string') return error.code;
  return typeof error?.message === 'string' ? error.message : String(error);
}

async function verifyPinnedPagesIps({
  sourceCommit,
  assetManifest,
  request,
  requestAsset,
  timeoutMs,
  allowHttpFallback
}) {
  const routes = [];
  const failures = [];

  for(const ip of PAGES_IPS) {
    let protocol = 'https:';
    let response;
    try {
      response = await request({
        protocol, host: PAGES_HOST, ip, path: requestPath(sourceCommit), timeoutMs,
        servername: PAGES_TLS_HOST
      });
    } catch(error) {
      if(!allowHttpFallback || !isCertificateNotReady(error)) {
        failures.push(errorLabel(error) + ' at ' + ip);
        continue;
      }
      protocol = 'http:';
      try {
        response = await request({
          protocol, host: PAGES_HOST, ip, path: requestPath(sourceCommit), timeoutMs
        });
      } catch(fallbackError) {
        failures.push(errorLabel(fallbackError) + ' at ' + ip);
        continue;
      }
    }

    if(!responseMatches(response, sourceCommit)) {
      failures.push('HTTP ' + (response?.status ?? 'unknown') + ' at ' + ip);
      continue;
    }

    const routeFailure = await retiredVersionPathFailure({
      protocol, host: PAGES_HOST, ip, sourceCommit, request, timeoutMs,
      servername: protocol === 'https:' ? PAGES_TLS_HOST : undefined
    });
    if(routeFailure) {
      failures.push(routeFailure + ' at ' + ip);
      continue;
    }

    try {
      await verifyDeploymentAssetManifest({
        manifest: assetManifest,
        sourceCommit,
        baseUrl: protocol + '//' + PAGES_HOST + '/',
        requestAsset: ({path}) => requestAsset({
          protocol,
          host: PAGES_HOST,
          ip,
          path,
          timeoutMs,
          maxResponseBytes: MAX_PAGE_ASSET_BYTES,
          ...(protocol === 'https:' ? {servername: PAGES_TLS_HOST} : {})
        })
      });
    } catch(error) {
      if(typeof error?.code !== 'string') throw error;
      failures.push('asset verification failed at ' + ip + ': ' + errorLabel(error));
      continue;
    }

    routes.push({transport: protocol.slice(0, -1), ip});
  }

  if(failures.length > 0) return {result: null, failure: failures.join('; ')};
  return {result: {routes}, failure: null};
}

export async function verifyPagesOrigin({
  origin,
  sourceCommit,
  request = requestText,
  requestAsset = requestBytes,
  assetManifest,
  sleep = (duration) => new Promise((resolveSleep) => setTimeout(resolveSleep, duration)),
  now = () => Date.now(),
  timeoutMs = 10 * 60 * 1000,
  pollIntervalMs = 10 * 1000,
  requestTimeoutMs = 8 * 1000
} = {}) {
  if(origin !== 'k3s' && origin !== 'pages') fail('origin must be k3s or pages');
  if(typeof sourceCommit !== 'string' || !COMMIT_PATTERN.test(sourceCommit)) {
    fail('source commit must be a full 40-character SHA');
  }
  if(!assetManifest) fail('published asset manifest is required');
  if(!Number.isFinite(timeoutMs) || timeoutMs < 0) fail('timeout must be a non-negative number');
  if(!Number.isFinite(pollIntervalMs) || pollIntervalMs <= 0) fail('poll interval must be a positive number');

  const deadline = now() + timeoutMs;
  const path = requestPath(sourceCommit);
  let lastResult = 'no response';
  const deadlineError = () => Object.assign(
    new Error('Pages verification deadline exceeded'), {code: 'ERR_PAGES_VERIFICATION_DEADLINE'}
  );
  const requestWithinDeadline = async(options) => {
    const remainingMs = deadline - now();
    if(remainingMs <= 0) throw deadlineError();
    const response = await request({
      ...options,
      timeoutMs: Math.min(options.timeoutMs ?? requestTimeoutMs, remainingMs)
    });
    if(now() >= deadline) throw deadlineError();
    return response;
  };
  const requestAssetWithinDeadline = async(options) => {
    const remainingMs = deadline - now();
    if(remainingMs <= 0) throw deadlineError();
    const response = await requestAsset({
      ...options,
      timeoutMs: Math.min(options.timeoutMs ?? requestTimeoutMs, remainingMs)
    });
    if(now() >= deadline) throw deadlineError();
    return response;
  };

  do {
    let publicVerified = origin === 'k3s';
    let publicFailure = '';
    if(origin === 'pages') {
      try {
        const response = await requestWithinDeadline({
          protocol: 'https:', host: PAGES_HOST, path, timeoutMs: requestTimeoutMs
        });
        if(!responseMatches(response, sourceCommit)) {
          publicFailure = 'HTTP ' + (response?.status ?? 'unknown');
        } else {
          const routeFailure = await retiredVersionPathFailure({
            protocol: 'https:', host: PAGES_HOST, sourceCommit, request: requestWithinDeadline, timeoutMs: requestTimeoutMs
          });
          if(routeFailure) {
            publicFailure = routeFailure;
          } else {
            try {
              await verifyDeploymentAssetManifest({
                manifest: assetManifest,
                sourceCommit,
                baseUrl: 'https://' + PAGES_HOST + '/',
                requestAsset: ({path: assetRequestPath}) => requestAssetWithinDeadline({
                  protocol: 'https:',
                  host: PAGES_HOST,
                  path: assetRequestPath,
                  timeoutMs: requestTimeoutMs,
                  maxResponseBytes: MAX_PAGE_ASSET_BYTES
                })
              });
              publicVerified = true;
            } catch(error) {
              if(typeof error?.code !== 'string') throw error;
              if(error?.code === 'ERR_PAGES_VERIFICATION_DEADLINE') throw error;
              publicFailure = errorLabel(error);
            }
          }
        }
      } catch(error) {
        if(typeof error?.code !== 'string') throw error;
        publicFailure = errorLabel(error);
      }
    }

    const pinned = await verifyPinnedPagesIps({
      sourceCommit,
      assetManifest,
      request: requestWithinDeadline,
      requestAsset: requestAssetWithinDeadline,
      timeoutMs: requestTimeoutMs,
      allowHttpFallback: origin === 'k3s'
    });
    if(pinned.result && publicVerified) {
      if(now() >= deadline) throw deadlineError();
      return pinned.result;
    }
    if(!pinned.result) lastResult = 'direct Pages origin check failed: ' + pinned.failure;
    else lastResult = 'public Pages origin check failed: ' + publicFailure;

    if(now() >= deadline) break;
    await sleep(Math.min(pollIntervalMs, deadline - now()));
  } while(now() < deadline);

  fail('version and asset check timed out for ' + sourceCommit + ' (' + lastResult + ')');
}

function option(args, name, fallback) {
  const index = args.indexOf(name);
  if(index === -1) return fallback;
  const value = args[index + 1];
  if(!value || value.startsWith('--')) fail(`${name} requires a value`);
  return value;
}

async function main() {
  const args = process.argv.slice(2);
  if(args[0] !== 'verify') {
    fail('usage: verify-pages-origin.mjs verify --origin <k3s|pages> --commit <sha> --asset-manifest <file>');
  }
  const origin = option(args, '--origin');
  const sourceCommit = option(args, '--commit');
  const assetManifestPath = resolve(option(args, '--asset-manifest'));
  const timeoutSeconds = Number(option(args, '--timeout-seconds', '600'));
  if(!Number.isFinite(timeoutSeconds) || timeoutSeconds < 0) fail('--timeout-seconds must be non-negative');
  const manifestStat = lstatSync(assetManifestPath);
  if(!manifestStat.isFile() || manifestStat.isSymbolicLink()) {
    fail('asset manifest must be a regular, non-symlink file');
  }
  let assetManifest;
  try {
    assetManifest = JSON.parse(readFileSync(assetManifestPath, 'utf8'));
  } catch {
    fail('asset manifest is invalid JSON');
  }

  const result = await verifyPagesOrigin({
    origin, sourceCommit, assetManifest, timeoutMs: timeoutSeconds * 1000
  });
  console.log('pages_origin_routes=verified count=' + result.routes.length + ' ips=' +
    result.routes.map((route) => route.ip + ':' + route.transport).join(','));
  console.log(origin === 'pages' ? 'rollout=verified sha=' + sourceCommit : 'pages=verified sha=' + sourceCommit);
}

const invokedScript = process.argv[1] && resolve(process.argv[1]);
if(invokedScript === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
