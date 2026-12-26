// The server the account worker was started for: it is written into the worker's source.
import {expect, type Page} from '@playwright/test';

const SOURCE_KEY = '__test_mtproto_worker_source';

export async function captureWorkerTarget(page: Page) {
  await page.addInitScript((key) => {
    const createObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (object) => {
      if(object instanceof Blob && object.type === 'application/javascript') {
        void object.text().then((source) => {
          if(source.includes('__TEAGRAM_ACTIVE_MTPROTO_TARGET__')) sessionStorage.setItem(key, source);
        });
      }
      return createObjectURL(object);
    };
  }, SOURCE_KEY);
}

// how many account workers the page has started, counted from a `new SharedWorker` on such a source
export async function countAccountWorkers(page: Page) {
  await page.addInitScript(() => {
    const accountSources = new Set<string>();
    const started: string[] = [];
    const createObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (object) => {
      const url = createObjectURL(object);
      if(object instanceof Blob && object.type === 'application/javascript') {
        void object.text().then((source) => {
          if(source.includes('__TEAGRAM_ACTIVE_MTPROTO_TARGET__')) accountSources.add(url);
        });
      }
      return url;
    };
    window.SharedWorker = new Proxy(window.SharedWorker, {
      construct(target, args, newTarget) {
        started.push(String(args[0]));
        return Reflect.construct(target, args, newTarget);
      }
    });
    (window as any).__countAccountWorkers = () => started.filter((url) => accountSources.has(url)).length;
  });
  return () => page.evaluate(() => (window as any).__countAccountWorkers() as number);
}

export async function readWorkerTarget(page: Page) {
  const read = () => page.evaluate((key) => sessionStorage.getItem(key), SOURCE_KEY);
  await expect.poll(read, {timeout: 30_000}).toContain('__TEAGRAM_ACTIVE_MTPROTO_TARGET__');
  const expression = (await read()).match(/globalThis\.__TEAGRAM_ACTIVE_MTPROTO_TARGET__=JSON\.parse\(("(?:\\.|[^"])*")\)/);
  expect(expression).not.toBeNull();
  return JSON.parse(JSON.parse(expression![1]) as string) as {mode: string, endpoint: string, publicKey: string};
}
