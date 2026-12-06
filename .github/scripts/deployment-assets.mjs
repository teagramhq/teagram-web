import {createHash} from 'node:crypto';
import {request as httpRequest} from 'node:http';
import {
  lstatSync,
  readFileSync,
  readdirSync
} from 'node:fs';
import {join, resolve, sep} from 'node:path';
import {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';

const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const PRIVATE_SIGN_IN_CHUNK_PATTERN = /\b(PrivateSignInCard-[A-Za-z0-9_-]+\.js(?:\?[^"'`\s)]*)?)/g;
const APP_ASSET_REFERENCE_PATTERN = /["'`]([^"'`]+?\.(?:js|css|json|wasm|woff2?|ttf|otf|svg|png|jpe?g|gif|webp|avif|ico|mp3|mp4|webm)(?:[?#][^"'`]*)?)["'`]/gi;
const HASHED_APP_ASSET_PATTERN = /-[A-Za-z0-9_-]{6,}\.(?:js|css|json|wasm|woff2?|ttf|otf|svg|png|jpe?g|gif|webp|avif|ico|mp3|mp4|webm)$/i;
const OPTIONAL_DEPLOYMENT_CONFIG_PATH = 'teagram-config.json';
const DEPLOYMENT_INDEX_CHECK_PATH = '.well-known/teagram-web/deployment-index.html';
const CSS_URL_PATTERN = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
const ARTIFACT_ORIGIN = 'https://artifact.invalid';
const ASSET_VERIFICATION_WORKERS = 4;
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);
const KUBERNETES_SERVICE_PROXY_PATH = /^\/api\/v1\/namespaces\/[^/]+\/services\/[^/]+\/proxy\/?$/;

function fail(message) {
  throw new Error('[deployment-assets] ' + message);
}

function failAssetResponse(message) {
  const error = new Error('[deployment-assets] ' + message);
  error.code = 'ERR_DEPLOYMENT_ASSET_RESPONSE';
  throw error;
}

function isLoopbackKubernetesServiceProxy(url) {
  return url.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(url.hostname) &&
    KUBERNETES_SERVICE_PROXY_PATH.test(url.pathname);
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function walkFiles(directory, prefix = '') {
  const files = [];
  const entries = readdirSync(directory, {withFileTypes: true})
    .sort((left, right) => compareText(left.name, right.name));

  for(const entry of entries) {
    const absolutePath = join(directory, entry.name);
    const relativePath = prefix ? join(prefix, entry.name) : entry.name;
    const stat = lstatSync(absolutePath);

    if(stat.isSymbolicLink()) fail('artifact contains a symlink: ' + relativePath);
    if(stat.isDirectory()) {
      files.push(...walkFiles(absolutePath, relativePath));
      continue;
    }
    if(!stat.isFile()) fail('artifact contains a non-regular file: ' + relativePath);

    files.push({
      path: relativePath.split(sep).join('/'),
      absolutePath,
      size: stat.size,
      sha256: createHash('sha256').update(readFileSync(absolutePath)).digest('hex')
    });
  }

  return files;
}

function readAttribute(attributes, name) {
  const match = attributes.match(new RegExp("\\b" + name + "\\s*=\\s*([\"'])(.*?)\\1", 'i'));
  return match?.[2];
}

function assetReference(reference, importerPath) {
  let url;
  try {
    const importerUrl = new URL('/' + (importerPath === 'index.html' ? '' : importerPath), ARTIFACT_ORIGIN);
    url = new URL(reference, importerUrl);
  } catch {
    fail('artifact contains an invalid asset reference: ' + reference);
  }

  if(url.origin !== ARTIFACT_ORIGIN) return null;
  let path;
  try {
    path = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
  } catch {
    fail('artifact contains an invalid encoded asset path: ' + reference);
  }
  if(!path || path === '.') path = 'index.html';
  if(path.split('/').some((part) => part === '..' || part === '.')) {
    fail('artifact asset path escapes its root: ' + reference);
  }
  return {path, search: url.search};
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function requestLoopbackResponse(url, options) {
  return new Promise((resolve, reject) => {
    const requestHeaders = Object.fromEntries(new Headers(options.headers).entries());
    requestHeaders['accept-encoding'] = 'identity';
    const request = httpRequest(url, {
      agent: false,
      method: options.method || 'GET',
      headers: requestHeaders
    }, (incoming) => {
      const responseHeaders = new Headers();
      for(const [name, value] of Object.entries(incoming.headers)) {
        if(value !== undefined) responseHeaders.set(name, Array.isArray(value) ? value.join(', ') : value);
      }

      const status = incoming.statusCode || 502;
      const body = [204, 205, 304].includes(status) ? null : Readable.toWeb(incoming);
      if(body === null) incoming.resume();
      resolve(new Response(body, {
        status,
        statusText: incoming.statusMessage,
        headers: responseHeaders
      }));
    });
    request.once('error', reject);
    request.end();
  });
}

export function fetchDeploymentResponse(url, options = {}) {
  const target = url instanceof URL ? url : new URL(url);
  if(target.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(target.hostname)) {
    return requestLoopbackResponse(target, options);
  }
  return fetch(target, options);
}

function isRequiredHashedAsset(path) {
  return path !== OPTIONAL_DEPLOYMENT_CONFIG_PATH && HASHED_APP_ASSET_PATTERN.test(path);
}

async function readPublishedSizeBody(response, filePath, expectedSize) {
  const declaredSize = Number(response.headers.get('content-length'));
  if(Number.isFinite(declaredSize) && declaredSize > expectedSize) {
    failAssetResponse('served asset ' + filePath + ' is larger than the published artifact');
  }

  const reader = response.body?.getReader();
  if(!reader) return Buffer.alloc(0);

  const chunks = [];
  let size = 0;
  while(true) {
    const {value, done} = await reader.read();
    if(done) break;
    size += value.byteLength;
    if(size > expectedSize) {
      await reader.cancel();
      failAssetResponse('served asset ' + filePath + ' is larger than the published artifact');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, size);
}

function validateManifest(manifest) {
  if(!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    fail('asset manifest must be an object');
  }
  if(typeof manifest.sourceCommit !== 'string' || !COMMIT_PATTERN.test(manifest.sourceCommit)) {
    fail('asset manifest source commit is invalid');
  }
  if(typeof manifest.artifactDigest !== 'string' || !DIGEST_PATTERN.test(manifest.artifactDigest)) {
    fail('asset manifest artifact digest is invalid');
  }
  if(!Array.isArray(manifest.files) || manifest.files.length === 0) {
    fail('asset manifest must contain files');
  }

  const paths = new Set();
  for(const file of manifest.files) {
    if(!file || typeof file !== 'object' || Array.isArray(file)) {
      fail('asset manifest contains an invalid file entry');
    }
    if(typeof file.path !== 'string' || !file.path || file.path.startsWith('/') ||
      file.path.split('/').some((part) => !part || part === '.' || part === '..')) {
      fail('asset manifest contains an unsafe path');
    }
    if(paths.has(file.path)) fail('asset manifest contains a duplicate path: ' + file.path);
    paths.add(file.path);
    if(typeof file.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(file.sha256)) {
      fail('asset manifest contains an invalid SHA-256 for ' + file.path);
    }
    if(!Number.isSafeInteger(file.size) || file.size < 0) {
      fail('asset manifest contains an invalid size for ' + file.path);
    }
    if(typeof file.role !== 'string' || !file.role) {
      fail('asset manifest contains an invalid role for ' + file.path);
    }
    if(!Array.isArray(file.queries) || file.queries.length === 0 ||
      file.queries.some((query) => typeof query !== 'string' || (query && !query.startsWith('?')) || query.includes('#')) ||
      new Set(file.queries).size !== file.queries.length) {
      fail('asset manifest contains invalid browser queries for ' + file.path);
    }
  }

  if(!manifest.files.some((file) => file.path === 'index.html' && file.role.split(',').includes('index'))) {
    fail('asset manifest does not include index.html');
  }
  if(!manifest.files.some((file) => file.path === 'mtproto-target.json' && file.role.split(',').includes('artifact-identity'))) {
    fail('asset manifest does not include mtproto-target.json');
  }
  if(!manifest.files.some((file) => file.role.split(',').includes('app'))) {
    fail('asset manifest does not include the application entry bundle');
  }
  if(!manifest.files.some((file) => file.role.split(',').includes('private-signin-chunk'))) {
    fail('asset manifest does not include the PrivateSignInCard chunk');
  }
}

export function createDeploymentAssetManifest({
  rootDirectory,
  sourceCommit,
  artifactDigest
} = {}) {
  if(typeof rootDirectory !== 'string' || !rootDirectory) fail('artifact root is missing');
  if(typeof sourceCommit !== 'string' || !COMMIT_PATTERN.test(sourceCommit)) {
    fail('source commit must be a full 40-character SHA');
  }
  if(artifactDigest !== undefined && (typeof artifactDigest !== 'string' || !DIGEST_PATTERN.test(artifactDigest))) {
    fail('artifact digest is invalid');
  }

  const root = resolve(rootDirectory);
  const rootStat = lstatSync(root);
  if(!rootStat.isDirectory() || rootStat.isSymbolicLink()) fail('artifact root must be a real directory');

  const files = walkFiles(root);
  const filesByPath = new Map(files.map((file) => [file.path, file]));
  const targetFile = filesByPath.get('mtproto-target.json');
  if(!targetFile) fail('artifact manifest is missing');

  let target;
  try {
    target = JSON.parse(readFileSync(targetFile.absolutePath, 'utf8'));
  } catch {
    fail('artifact manifest is invalid JSON');
  }
  if(target?.sourceCommit !== sourceCommit) fail('artifact manifest source commit does not match');
  if(typeof target.artifactDigest !== 'string' || !DIGEST_PATTERN.test(target.artifactDigest)) {
    fail('artifact manifest digest is invalid');
  }
  if(artifactDigest !== undefined && target.artifactDigest !== artifactDigest) {
    fail('artifact manifest digest does not match the selected publication');
  }

  const selected = new Map();
  const addAsset = (path, role, search = null) => {
    if(!path) return;
    const file = filesByPath.get(path);
    if(!file) fail('referenced artifact asset is missing: ' + path);
    const existing = selected.get(path);
    if(existing) {
      if(!existing.roles.includes(role)) existing.roles.push(role);
      if(search !== null && !existing.queries.includes(search)) existing.queries.push(search);
      return;
    }
    selected.set(path, {
      path,
      sha256: file.sha256,
      size: file.size,
      roles: [role],
      queries: [search ?? '']
    });
  };

  const scannedStylesheets = new Set();
  const scanStylesheet = (path) => {
    if(scannedStylesheets.has(path)) return;
    scannedStylesheets.add(path);
    const stylesheet = readFileSync(filesByPath.get(path).absolutePath, 'utf8');
    for(const cssMatch of stylesheet.matchAll(CSS_URL_PATTERN)) {
      const resource = assetReference(cssMatch[2], path);
      if(!resource) continue;
      if(!filesByPath.has(resource.path)) {
        if(isRequiredHashedAsset(resource.path)) {
          fail('referenced artifact asset is missing: ' + resource.path);
        }
        continue;
      }
      addAsset(resource.path, 'stylesheet-resource', resource.search);
    }
  };

  const indexFile = filesByPath.get('index.html');
  if(!indexFile) fail('artifact root has no index.html');
  const html = readFileSync(indexFile.absolutePath, 'utf8');
  addAsset('index.html', 'index');
  addAsset('mtproto-target.json', 'artifact-identity');

  const appScripts = [];
  for(const match of html.matchAll(/<script\b([^>]*)>/gi)) {
    const attributes = match[1];
    if((readAttribute(attributes, 'type') || '').toLowerCase() !== 'module') continue;
    const source = readAttribute(attributes, 'src');
    if(source && /\.js(?:[?#]|$)/i.test(source)) appScripts.push(source);
  }
  if(appScripts.length !== 1) fail('index.html must reference exactly one module application bundle');
  const appReference = assetReference(appScripts[0], 'index.html');
  if(!appReference) fail('application entry bundle must be a local artifact asset');
  addAsset(appReference.path, 'app', appReference.search);
  const pendingScripts = [appReference.path];

  for(const match of html.matchAll(/<link\b([^>]*)>/gi)) {
    const attributes = match[1];
    const relations = (readAttribute(attributes, 'rel') || '').toLowerCase().split(/\s+/);
    if(!relations.includes('modulepreload') && !relations.includes('stylesheet')) continue;
    const href = readAttribute(attributes, 'href');
    if(!href) continue;
    const reference = assetReference(href, 'index.html');
    if(reference) {
      addAsset(reference.path, relations.includes('stylesheet') ? 'stylesheet' : 'modulepreload', reference.search);
      if(reference.path.endsWith('.js')) pendingScripts.push(reference.path);
      if(relations.includes('stylesheet')) scanStylesheet(reference.path);
    }
  }

  let privateSignInImports = 0;
  const visitedScripts = new Set();
  while(pendingScripts.length > 0) {
    const scriptPath = pendingScripts.shift();
    if(visitedScripts.has(scriptPath)) continue;
    visitedScripts.add(scriptPath);
    const file = filesByPath.get(scriptPath);
    if(!file) fail('referenced artifact asset is missing: ' + scriptPath);
    const contents = readFileSync(file.absolutePath, 'utf8');
    const matches = [...contents.matchAll(PRIVATE_SIGN_IN_CHUNK_PATTERN)];
    for(const match of matches) {
      const chunkReference = assetReference(match[1], file.path);
      if(!chunkReference) fail('PrivateSignInCard import must be a local artifact asset');
      addAsset(chunkReference.path, 'private-signin-chunk', chunkReference.search);
      addAsset(file.path, 'private-signin-reference');
      privateSignInImports += 1;
    }

    for(const match of contents.matchAll(APP_ASSET_REFERENCE_PATTERN)) {
      const reference = assetReference(match[1], file.path);
      if(!reference) continue;
      if(!filesByPath.has(reference.path)) {
        if(isRequiredHashedAsset(reference.path)) {
          fail('referenced artifact asset is missing: ' + reference.path);
        }
        continue;
      }
      addAsset(reference.path, 'application-module', reference.search);
      if(reference.path.endsWith('.js')) pendingScripts.push(reference.path);
      if(reference.path.endsWith('.css')) scanStylesheet(reference.path);
    }
  }
  if(privateSignInImports === 0) fail('artifact has no PrivateSignInCard module reference');

  for(const file of files) {
    if(/(^|\/)sw-[A-Za-z0-9_-]+\.js$/.test(file.path)) {
      addAsset(file.path, 'service-worker');
    }
  }

  const manifest = {
    sourceCommit,
    artifactDigest: target.artifactDigest,
    files: [...selected.values()]
      .sort((left, right) => compareText(left.path, right.path))
      .map((file) => ({
        path: file.path,
        sha256: file.sha256,
        size: file.size,
        role: file.roles.sort().join(','),
        queries: file.queries.sort(compareText)
      }))
  };
  validateManifest(manifest);
  return manifest;
}

export function deploymentAssetRequestPath(baseUrl, filePath, search = '') {
  if(typeof filePath !== 'string' || !filePath) fail('asset path is missing');
  if(typeof search !== 'string' || (search && !search.startsWith('?')) || search.includes('#')) {
    fail('asset query string is invalid');
  }

  let base;
  try {
    base = new URL(baseUrl);
  } catch {
    fail('deployment origin is invalid');
  }
  if(base.protocol !== 'http:' && base.protocol !== 'https:') fail('deployment origin must use HTTP or HTTPS');
  if(!base.pathname.endsWith('/')) base.pathname += '/';

  const encodedPath = filePath === 'index.html'
    ? isLoopbackKubernetesServiceProxy(base) ? DEPLOYMENT_INDEX_CHECK_PATH : ''
    : filePath.split('/').map((part) => encodeURIComponent(part)).join('/');
  const target = new URL(encodedPath, base.origin + base.pathname);
  target.search = search;
  return target.pathname + target.search;
}

export async function verifyDeploymentAssetManifest({
  manifest,
  sourceCommit,
  baseUrl,
  requestAsset
} = {}) {
  validateManifest(manifest);
  if(sourceCommit !== manifest.sourceCommit) fail('asset manifest source commit does not match deployment');
  if(typeof baseUrl !== 'string' || !baseUrl) fail('deployment origin is missing');
  if(requestAsset !== undefined && typeof requestAsset !== 'function') fail('asset request handler is invalid');
  let base;
  try {
    base = new URL(baseUrl);
  } catch {
    fail('deployment origin is invalid');
  }
  if(base.protocol !== 'http:' && base.protocol !== 'https:') fail('deployment origin must use HTTP or HTTPS');
  const useIndexCheckRoute = isLoopbackKubernetesServiceProxy(base);

  const verified = new Array(manifest.files.length);
  let nextIndex = 0;
  let firstError;
  async function verifyNextAsset() {
    while(!firstError) {
      const index = nextIndex++;
      if(index >= manifest.files.length) return;
      const file = manifest.files[index];
      try {
        for(const search of file.queries) {
          const path = deploymentAssetRequestPath(baseUrl, file.path, search);
          const displayPath = file.path + search;
          let response;
          if(requestAsset) {
            response = await requestAsset({filePath: file.path, path, sourceCommit, query: search});
          } else {
            let url;
            try {
              url = new URL(path, baseUrl);
            } catch {
              fail('deployment asset URL is invalid: ' + displayPath);
            }
            const fetched = await fetchDeploymentResponse(url, {
              cache: 'no-store',
              redirect: 'error',
              headers: useIndexCheckRoute && file.path === 'index.html'
                ? {accept: 'application/octet-stream'}
                : undefined
            });
            if(fetched.status !== 200) {
              await fetched.body?.cancel().catch(() => {});
              failAssetResponse('served asset ' + displayPath + ' returned HTTP ' + fetched.status);
            }
            if(useIndexCheckRoute && file.path === 'index.html' && fetched.headers.get('content-type')
              ?.split(';', 1)[0].trim().toLowerCase() !== 'application/octet-stream') {
              await fetched.body?.cancel().catch(() => {});
              failAssetResponse('served index.html does not use application/octet-stream');
            }
            response = {
              status: fetched.status,
              bytes: await readPublishedSizeBody(fetched, displayPath, file.size),
              contentType: fetched.headers.get('content-type') || ''
            };
          }

          if(response?.status !== 200) {
            failAssetResponse('served asset ' + displayPath + ' returned HTTP ' + (response?.status ?? 'unknown'));
          }
          const bytes = Buffer.isBuffer(response.bytes)
            ? response.bytes
            : typeof response.body === 'string'
              ? Buffer.from(response.body)
              : null;
          if(!bytes) failAssetResponse('served asset ' + displayPath + ' has no response body');
          if(file.path.endsWith('.js') && typeof response.contentType === 'string' &&
            !response.contentType.toLowerCase().includes('javascript')) {
            failAssetResponse('served JavaScript asset ' + displayPath + ' has an invalid content type');
          }
          if(bytes.length !== file.size || sha256(bytes) !== file.sha256) {
            failAssetResponse('served asset ' + displayPath + ' differs from the published artifact');
          }
        }
        verified[index] = file.path;
      } catch(error) {
        firstError ||= error;
      }
    }
  }

  await Promise.all(Array.from(
    {length: Math.min(ASSET_VERIFICATION_WORKERS, manifest.files.length)},
    () => verifyNextAsset()
  ));
  if(firstError) throw firstError;
  return verified;
}

function option(args, name) {
  const index = args.indexOf(name);
  const value = args[index + 1];
  if(index === -1 || !value || value.startsWith('--')) fail(name + ' requires a value');
  return value;
}

function main() {
  const args = process.argv.slice(2);
  if(args[0] !== 'manifest') {
    fail('usage: deployment-assets.mjs manifest --dist <dir> --commit <sha> --artifact-digest <digest>');
  }

  const manifest = createDeploymentAssetManifest({
    rootDirectory: option(args, '--dist'),
    sourceCommit: option(args, '--commit'),
    artifactDigest: option(args, '--artifact-digest')
  });
  process.stdout.write(JSON.stringify(manifest) + '\n');
}

const invokedScript = process.argv[1] && resolve(process.argv[1]);
if(invokedScript === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch(error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
