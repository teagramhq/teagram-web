import {createHash} from 'node:crypto';
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {RETIRED_VERSION_URLS, SOURCE_COMMIT_PATH} from './pages-paths.mjs';

// Routes that every web root answers, whether or not a file backs them.
const FIXED_ROUTES = ['/'];

// Names for the unknown-path probes; the first one Pages answers with 404 at each depth is used.
const UNKNOWN_PROBE_NAMES = ['unknown-page', 'missing-page', 'absent-page', 'gone-page'];

// Routes with no Pages answer to compare, each with the reason it is left out of the check.
const EXCLUDED_ROUTE_RULES = [
  {
    match: (route) => route === '/healthz',
    reason: 'healthz is a k3s-only probe in nginx.conf, and Pages never publishes it (prepare-pages-site.mjs rejects it)'
  },
  {
    match: (route) => route === '/invite' || route === '/invite.html' || route.startsWith('/invite/'),
    reason: 'invite routes are never published to Pages, and prepare-pages-site.mjs rejects them'
  },
  {
    match: (route) => route === `/${SOURCE_COMMIT_PATH}`,
    reason: 'the Pages-generated source commit marker is read by the Pages deploy identity check only; the k3s copy proves its commit through its artifact manifest, and the failover monitor reads neither'
  },
  {
    match: (route) => RETIRED_VERSION_URLS.includes(route),
    reason: 'retired version paths are dropped at Pages publish, and the k3s image keeps the audited artifact unchanged'
  },
  {
    match: (route) => route === '/404.html' || route === '/404',
    reason: 'the Pages-generated 404.html error page is not an app route; Pages serves it with 200 at both paths, and the unknown-path probes compare its body at 404'
  }
];

export function excludedReason(route) {
  const rule = EXCLUDED_ROUTE_RULES.find((candidate) => candidate.match(route));
  return rule ? rule.reason : null;
}

function isRegularFile(path) {
  try {
    return statSync(path).isFile();
  } catch(error) {
    if(error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false;
    throw error;
  }
}

function walkFiles(directory, prefix = '') {
  const files = [];
  for(const entry of readdirSync(directory, {withFileTypes: true})) {
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if(entry.isDirectory()) {
      files.push(...walkFiles(join(directory, entry.name), relativePath));
    } else {
      files.push(relativePath);
    }
  }
  return files;
}

// Follows GitHub Pages: an exact file, then <dir>/index.html, then <path>.html, else 404.html with status 404.
export function pagesResponse(pagesRoot, route) {
  const relative = route.slice(1);
  const candidates = relative === '' ? ['index.html'] : [relative, `${relative}/index.html`, `${relative}.html`];
  for(const candidate of candidates) {
    if(isRegularFile(join(pagesRoot, candidate))) return {status: 200, file: candidate};
  }
  return {status: 404, file: '404.html'};
}

// A probe is a path Pages answers with 404, so a page in the web root at the same path cannot hide the 404 coverage.
function unknownProbe(pagesRoot, buildRoute) {
  for(const name of UNKNOWN_PROBE_NAMES) {
    const route = buildRoute(name);
    if(pagesResponse(pagesRoot, route).status === 404) return route;
  }
  throw new Error('no unknown probe path is free of Pages files; add a name to UNKNOWN_PROBE_NAMES');
}

// Pages must never answer these routes. Leaving them out of the comparison is only sound while it holds.
const NEVER_PUBLISHED_ROUTES = ['/healthz'];

function assertNeverPublished(pagesRoot) {
  for(const route of NEVER_PUBLISHED_ROUTES) {
    const response = pagesResponse(pagesRoot, route);
    if(response.status === 200) {
      throw new Error(`the Pages tree publishes ${route} from ${response.file}, which must never be a Pages route`);
    }
  }
}

function addFileRoutes(routes, file) {
  routes.add(`/${file}`);
  if(file.endsWith('.html')) routes.add(`/${file.slice(0, -'.html'.length)}`);
  if(file.endsWith('/index.html')) routes.add(`/${file.slice(0, -'/index.html'.length)}`);
}

// Every .html file in either tree is a route with and without its extension, and every <dir>/index.html is
// also its directory route, so a new page needs no edit here. The Pages tree adds the routes only it publishes.
export function deriveRoutes(webRoot, pagesRoot) {
  assertNeverPublished(pagesRoot);
  const routes = new Set(FIXED_ROUTES);
  routes.add(unknownProbe(pagesRoot, (name) => `/${name}`));
  routes.add(unknownProbe(pagesRoot, (name) => `/${name}/${name}/nested`));
  for(const file of [...walkFiles(resolve(webRoot)), ...walkFiles(resolve(pagesRoot))]) {
    addFileRoutes(routes, file);
  }
  return [...routes]
    .filter((route) => excludedReason(route) === null)
    .sort();
}

// A file name may hold '#' or '?', which a URL reads as a fragment or query, so each segment is encoded.
export function k3sRouteUrl(baseUrl, route) {
  const path = route.split('/').map((segment) => encodeURIComponent(segment)).join('/');
  return new URL(path, baseUrl);
}

function digest(body) {
  return createHash('sha256').update(body).digest('hex');
}

export async function compareRoutes({routes, pagesRoot, fetchK3s}) {
  const mismatches = [];
  for(const route of routes) {
    const k3s = await fetchK3s(route);
    const pages = pagesResponse(pagesRoot, route);
    const pagesBody = readFileSync(join(pagesRoot, pages.file));
    const k3sDigest = digest(k3s.body);
    const pagesDigest = digest(pagesBody);
    if(k3s.status !== pages.status || k3sDigest !== pagesDigest) {
      mismatches.push({
        route,
        k3sStatus: k3s.status,
        pagesStatus: pages.status,
        k3sDigest,
        pagesDigest
      });
    }
  }
  return mismatches;
}

export function formatMismatch(mismatch) {
  return `route ${mismatch.route}: k3s HTTP ${mismatch.k3sStatus} sha256:${mismatch.k3sDigest}, ` +
    `Pages HTTP ${mismatch.pagesStatus} sha256:${mismatch.pagesDigest}`;
}

function option(args, name) {
  const index = args.indexOf(name);
  const value = args[index + 1];
  if(index === -1 || !value || value.startsWith('--')) {
    throw new Error(`${name} requires a value`);
  }
  return value;
}

async function main() {
  const args = process.argv.slice(2);
  const imageRoot = option(args, '--image-root');
  const pagesRoot = option(args, '--pages-site');
  const baseUrl = option(args, '--base-url');

  const routes = deriveRoutes(imageRoot, resolve(pagesRoot));
  const mismatches = await compareRoutes({
    routes,
    pagesRoot: resolve(pagesRoot),
    fetchK3s: async(route) => {
      const response = await fetch(k3sRouteUrl(baseUrl, route), {cache: 'no-store', redirect: 'manual'});
      return {status: response.status, body: Buffer.from(await response.arrayBuffer())};
    }
  });

  console.log(`static routes checked: ${routes.length}`);
  if(mismatches.length > 0) {
    for(const mismatch of mismatches) console.error(`::error::${formatMismatch(mismatch)}`);
    process.exitCode = 1;
  }
}

if(process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
