type LoadedURLLoad = {
  valid: boolean,
  url: string,
  generation: number
};

let loadedURLs = new Set<string>();
let pendingLoads = new Map<string, Set<LoadedURLLoad>>();
let generation = 0;

export function hasLoadedURL(url: string) {
  return loadedURLs.has(url);
}

export function markLoadedURL(url: string) {
  loadedURLs.add(url);
}

export function beginLoadedURLLoad(url: string): LoadedURLLoad {
  const load = {valid: true, url, generation};
  const loads = pendingLoads.get(url) ?? new Set();
  loads.add(load);
  pendingLoads.set(url, loads);
  return load;
}

export function finishLoadedURLLoad(load: LoadedURLLoad, loaded: boolean) {
  const loads = pendingLoads.get(load.url);
  loads?.delete(load);
  if(!loads?.size) {
    pendingLoads.delete(load.url);
  }

  if(loaded && load.valid && load.generation === generation) {
    markLoadedURL(load.url);
  }
  load.valid = false;
}

export function resetLoadedURLCache() {
  ++generation;
  loadedURLs = new Set();
  pendingLoads = new Map();
}

export function forgetLoadedURL(url: string) {
  loadedURLs.delete(url);
  const loads = pendingLoads.get(url);
  if(loads) {
    for(const load of loads) {
      load.valid = false;
    }
    pendingLoads.delete(url);
  }
}
