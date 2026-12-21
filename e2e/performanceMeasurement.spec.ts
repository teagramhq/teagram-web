import {expect, test} from '@playwright/test';
import {beginMeasurement, captureFixtureStorage, finishIncompleteScroll, getContactsFailureDetails, getContactsRpcFailureDetails, observeFirstVisibleChatList, startMeasurementAtClick, waitForFirstVisibleBubble, waitForFirstVisibleChatList, waitForDialogHistoryPrefetches, waitForPartnerDialogHistoryPrefetch, withLockedDialogHistoryPrefetch} from './performanceMeasurement';
import {createServer, type ServerResponse} from 'node:http';
import * as bundleMeasurement from './performanceBundleBytes';
import {LOTTIE_FRAME_BG_CSS, waitForFirstStickerFrame, waitUntilOnScreen} from './lottieFrameMeasurement';

test('waits for the first sticker frame event after pixels are visible', async({page}) => {
  await page.setContent(`<div id="performance-first-sticker" style="width:80px;height:80px;background:${LOTTIE_FRAME_BG_CSS}"><div style="width:40px;height:40px;background:blue"></div></div>`);
  const visibleAt = await waitUntilOnScreen(page, page.locator('#performance-first-sticker'), 1_000);
  expect(visibleAt).not.toBeNull();

  const firstFrame = waitForFirstStickerFrame(page, 1_000);
  await page.waitForTimeout(25);
  await page.evaluate(() => { (window as any).__performanceFirstStickerFrameAt = performance.now(); });

  const firstFrameAt = await firstFrame;
  expect(firstFrameAt).toBeGreaterThanOrEqual(visibleAt!);
});

test('forgets an abandoned shared-worker request after document reload', async({page}) => {
  const held: ServerResponse[] = [];
  let releaseResponses = false;
  const replyToWorker = (response: ServerResponse) => {
    if(!response.destroyed) response.end('onconnect = (event) => event.ports[0].postMessage("ready");');
  };
  const server = createServer((request, response) => {
    if(request.url === '/worker.js') {
      response.setHeader('Content-Type', 'text/javascript');
      if(releaseResponses) replyToWorker(response);
      else held.push(response);
    } else {
      response.setHeader('Content-Type', 'text/html');
      response.end('<script>const worker = new SharedWorker("/worker.js"); worker.port.onmessage = () => window.workerReady(); fetch("/worker.js").then(r => r.text());</script>');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if(!address || typeof address === 'string') throw new Error('Server did not bind to a port');
    const origin = `http://127.0.0.1:${address.port}`;
    const tracker = bundleMeasurement.createBundleRequestTracker(origin);
    let workerStarts = 0;
    let readyCount = 0;
    bundleMeasurement.trackBundleDocumentNavigation(page, tracker);
    page.on('request', (request) => {
      if(request.url().endsWith('/worker.js') && request.resourceType() === 'script') ++workerStarts;
      tracker.requestStarted(request);
    });
    page.on('requestfinished', (request) => tracker.requestFinished(request));
    page.on('requestfailed', (request) => tracker.requestFailed(request));
    await page.exposeFunction('workerReady', () => { ++readyCount; tracker.workerReady(`${origin}/worker.js`); });
    await page.goto(origin, {waitUntil: 'domcontentloaded'});
    await expect.poll(() => workerStarts).toBe(1);
    expect(readyCount).toBe(0);
    await page.evaluate(() => { location.hash = 'same-document'; });
    await expect(tracker.waitForIdle(10, 100)).rejects.toThrow('did not settle');
    await page.reload({waitUntil: 'domcontentloaded'});
    await expect.poll(() => workerStarts).toBe(2);
    releaseResponses = true;
    held.forEach(replyToWorker);
    await tracker.waitForIdle(25, 3_000);
    expect(workerStarts).toBe(2);
    expect(readyCount).toBe(1);
  } finally {
    await page.close();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('retains the incomplete scroll error when trace cleanup fails', async() => {
  await expect(finishIncompleteScroll('scroll reached message 30, expected 20', true, async() => {
    throw new Error('trace failed');
  })).rejects.toThrow('scroll reached message 30, expected 20; frame trace cleanup failed: Error: trace failed');
  await expect(finishIncompleteScroll('scroll reached message 30, expected 20', false, async() => {})).resolves.toBeUndefined();
});

test('reports contacts container state when no contact rows appear', async({page}) => {
  await page.setContent('<div id="contacts-container"><input class="input-search-input" value="x"><ul id="contacts"></ul></div>');
  expect(await getContactsFailureDetails(page)).toEqual({
    containerCount: 1, listCount: 1, rowCount: 0, searchLength: 1
  });
});

test('reports unavailable contact diagnostics without replacing the scenario error', async({page}) => {
  await page.close();
  expect(await getContactsFailureDetails(page)).toBeNull();
  expect(await getContactsRpcFailureDetails(page)).toEqual({error: 'page unavailable'});
});

test('distinguishes a timed-out contact RPC trace from an empty trace', async({page}) => {
  await page.evaluate(() => {
    (window as any).rootScope = {managers: {apiManager: {getPerformanceRpcTrace: () => new Promise(() => {})}}};
  });
  expect(await getContactsRpcFailureDetails(page)).toEqual({timedOut: true});
  await page.evaluate(() => {
    (window as any).rootScope.managers.apiManager.getPerformanceRpcTrace = () => Promise.resolve({calls: []});
  });
  expect(await getContactsRpcFailureDetails(page)).toEqual([]);
});

test('starts the measured window when the browser dispatches the click', async({page}) => {
  await page.setContent('<button>Open chat</button>');
  await page.evaluate(() => {
    (window as any).__teagramPerf = {started: performance.now()};
  });
  const button = page.getByRole('button', {name: 'Open chat'});
  await button.evaluate((element) => element.addEventListener('click', (event) => event.stopImmediatePropagation(), {capture: true}));
  await startMeasurementAtClick(button);
  await page.waitForTimeout(30);
  await button.click();

  const measurement = await page.evaluate(() => (window as any).__teagramPerf);
  expect(measurement.started).toBeGreaterThan(0);
  expect(measurement.preInteractionMs).toBeGreaterThanOrEqual(30);
  expect(measurement.started).toBe(measurement.clickAt);
});

test('records the mouse and click when the peer row is replaced after arming', async({page}) => {
  await page.setContent('<button class="chatlist-chat" data-peer-id="42">Open chat</button>');
  await page.evaluate(() => {
    (window as any).__teagramPerf = {started: performance.now()};
  });
  const row = page.locator('.chatlist-chat[data-peer-id="42"]');
  await startMeasurementAtClick(row, true);
  await row.evaluate((element) => element.replaceWith(element.cloneNode(true)));
  await page.locator('.chatlist-chat[data-peer-id="42"]').click();

  const {clickAt, rpcStartedAtMs} = await page.evaluate(() => (window as any).__teagramPerf);
  expect(Number.isFinite(clickAt)).toBe(true);
  expect(Number.isFinite(rpcStartedAtMs)).toBe(true);
  expect(rpcStartedAtMs).toBeLessThanOrEqual(clickAt);
});

test('includes history started by a chat row mousedown in the measurement window', async({page}) => {
  await page.setContent('<button class="chatlist-chat" data-peer-id="42">Open chat</button><main class="bubbles"></main>');
  await page.evaluate(() => {
    (window as any).__teagramPerf = {started: performance.now()};
    document.querySelector('.chatlist-chat')!.addEventListener('mousedown', () => {
      (window as any).historyRequestAt = performance.now();
      const bubble = document.createElement('div');
      bubble.className = 'bubble';
      bubble.dataset.mid = '1';
      bubble.dataset.peerId = '42';
      bubble.style.cssText = 'display:block;width:10px;height:10px';
      document.querySelector('.bubbles')!.append(bubble);
    });
  });
  const row = page.locator('.chatlist-chat[data-peer-id="42"]');
  await startMeasurementAtClick(row, true);
  await row.hover();
  await page.mouse.down();
  await page.waitForTimeout(30);
  await page.mouse.up();

  const boundary = await waitForFirstVisibleBubble(page);
  const historyRequestAt = await page.evaluate(() => (window as any).historyRequestAt as number);
  expect(boundary.rpcStartedAtMs).toBeLessThanOrEqual(historyRequestAt);
  expect(boundary.startedAtMs).toBeGreaterThan(historyRequestAt);
  expect(boundary.startedAtMs + boundary.ms).toBeGreaterThanOrEqual(historyRequestAt);
});

test('waits for an in-flight prefetch belonging to a replaced fixture row', async({page}) => {
  await page.setContent('<div id="chatlist-container"><div class="chatlist-chat" data-peer-id="42"></div></div>');
  await page.evaluate(() => {
    const row = document.querySelector('.chatlist-chat')!;
    const detachedRow = row.cloneNode(true);
    (window as any).appDialogsManager = {lazyLoadQueue: {queue: [{div: row}], inProcess: new Set([{div: detachedRow}])}};
  });
  let resolved = false;
  const waiting = waitForPartnerDialogHistoryPrefetch(page, 42, false).then(() => { resolved = true; });
  await page.waitForTimeout(100);
  expect(resolved).toBe(false);
  await page.evaluate(() => (window as any).appDialogsManager.lazyLoadQueue.inProcess.clear());
  await waiting;
  expect(resolved).toBe(true);
});

test('waits for a fixture row that appears after dialog reconciliation', async({page}) => {
  await page.setContent('<div id="chatlist-container"></div>');
  await page.evaluate(() => {
    (window as any).appDialogsManager = {lazyLoadQueue: {queue: [], inProcess: new Set()}};
  });

  let resolved = false;
  const waiting = waitForPartnerDialogHistoryPrefetch(page, 42, false).then(() => { resolved = true; });
  await page.waitForTimeout(30);
  expect(resolved).toBe(false);

  await page.evaluate(() => {
    const row = document.createElement('div');
    row.className = 'chatlist-chat';
    row.dataset.peerId = '42';
    document.querySelector('#chatlist-container')!.append(row);
  });
  await waiting;
  expect(resolved).toBe(true);
});

test('captures a restorable fixture after the first page of dialogs and peers commit separately', async({page, browser}) => {
  const origin = 'https://fixture.test';
  await page.route(origin + '/', (route) => route.fulfill({contentType: 'text/html', body: '<div>Other chat</div>'}));
  await page.goto(origin);
  await page.evaluate(async() => {
    const request = indexedDB.open('tweb-account-1', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('dialogs').put({peerId: 7}, '7');
      request.result.createObjectStore('users').put({id: 7}, '7');
      request.result.createObjectStore('chats');
    };
    await new Promise<void>((resolve) => { request.onsuccess = () => resolve(); });
    (window as any).db = request.result;
    (window as any).appDialogsManager = {xd: {
      loadedDialogsAtLeastOnce: true,
      sortedList: {getSortedItems: () => [{id: 42}, {id: 7}, {id: -9}]}
    }};
  });

  let captured = false;
  const snapshot = captureFixtureStorage(page, 42).then((state) => { captured = true; return state; });
  await page.waitForTimeout(100);
  expect(captured).toBe(false);
  await page.evaluate(() => {
    (window as any).db.transaction('dialogs', 'readwrite').objectStore('dialogs').put({peerId: 42, topMessage: {id: 9}}, '42');
  });
  await page.waitForTimeout(100);
  expect(captured).toBe(false);
  await page.evaluate(() => {
    (window as any).db.transaction('users', 'readwrite').objectStore('users').put({id: 42}, '42');
  });
  await page.waitForTimeout(300);
  expect(captured).toBe(false);
  await page.evaluate(() => {
    (window as any).db.transaction('dialogs', 'readwrite').objectStore('dialogs').put({peerId: -9}, '-9');
  });
  await page.waitForTimeout(500);
  expect(captured).toBe(false);
  await page.evaluate(() => {
    (window as any).db.transaction('chats', 'readwrite').objectStore('chats').put({id: 9}, '9');
  });

  const restored = await browser.newContext({storageState: await snapshot});
  try {
    const tab = await restored.newPage();
    await tab.route(origin + '/', (route) => route.fulfill({body: 'Restored'}));
    await tab.goto(origin);
    expect(await tab.evaluate(async() => {
      const request = indexedDB.open('tweb-account-1');
      await new Promise<void>((resolve) => { request.onsuccess = () => resolve(); });
      const transaction = request.result.transaction(['dialogs', 'users', 'chats']);
      const dialog = transaction.objectStore('dialogs').get('42');
      const user = transaction.objectStore('users').get('42');
      const group = transaction.objectStore('dialogs').get('-9');
      const chat = transaction.objectStore('chats').get('9');
      await new Promise<void>((resolve) => { transaction.oncomplete = () => resolve(); });
      return [dialog.result?.peerId, user.result?.id, group.result?.peerId, chat.result?.id];
    })).toEqual([42, 42, -9, 9]);
  } finally {
    await restored.close();
  }
});

test('scrolls a restored virtual chat list to the fixture for warm and cold opens', async({page}) => {
  await page.setContent(`
    <div id="chatlist-container" style="height:40px; overflow:auto">
      <div style="height:800px">
        <div class="chatlist-chat" data-peer-id="7" style="height:40px">Other</div>
      </div>
    </div>
  `);
  await page.evaluate(() => {
    const container = document.getElementById('chatlist-container')!;
    const row = container.querySelector<HTMLElement>('.chatlist-chat')!;
    const peers = Array.from({length: 20}, (_, index) => index === 12 ? 42 : index + 7);
    container.addEventListener('scroll', () => {
      row.dataset.peerId = String(peers[Math.floor(container.scrollTop / row.offsetHeight)]);
    });
    (window as any).appDialogsManager = {
      xd: {
        scrollable: {container},
        sortedList: {has: (id: number) => peers.includes(id), getSortedItems: () => peers.map((id) => ({id}))}
      },
      lazyLoadQueue: {
        queue: [], inProcess: new Set(), lockPromise: null as Promise<void> | null,
        lock() {
          if(row.dataset.peerId !== '42') throw new Error('fixture not mounted');
          this.lockPromise = Promise.resolve();
        },
        unlockAndRefresh() { this.lockPromise = null; }
      }
    };
    (window as any).rootScope = {managers: {
      apiManager: {invokeApi: async() => { throw new Error('already loaded'); }}
    }};
  });

  await waitForPartnerDialogHistoryPrefetch(page, 42);
  await expect(page.locator('.chatlist-chat[data-peer-id="42"]')).toBeVisible();
  expect(await page.evaluate(() => (window as any).appDialogsManager.lazyLoadQueue.lockPromise)).toBeNull();

  await page.locator('#chatlist-container').evaluate((container) => { container.scrollTop = 0; });
  await expect(page.locator('.chatlist-chat[data-peer-id="7"]')).toBeVisible();
  await withLockedDialogHistoryPrefetch(page, async() => {
    await expect(page.locator('.chatlist-chat[data-peer-id="42"]')).toBeVisible();
  }, 42);
});

test('scrolls a mounted fixture into view so its queued preview can finish before locking', async({page}) => {
  await page.setContent(`
    <div id="chatlist-container" style="height:40px; overflow:auto">
      <div style="height:400px"></div>
      <button class="chatlist-chat" data-peer-id="42">Chat</button>
    </div>
  `);
  const row = page.locator('.chatlist-chat');
  await expect(row).not.toBeInViewport();
  await row.evaluate((div) => {
    const item = {div};
    const events: string[] = (window as any).events = [];
    const queue = {
      queue: [item], inProcess: new Set(), lockPromise: null as Promise<void> | null,
      lock() { events.push('lock'); this.lockPromise = Promise.resolve(); },
      unlockAndRefresh() { events.push('unlock'); this.lockPromise = null; }
    };
    (window as any).appDialogsManager = {lazyLoadQueue: queue};
    const observer = new IntersectionObserver(([entry]) => {
      if(!entry.isIntersecting || queue.lockPromise) return;
      observer.disconnect();
      queue.queue.pop();
      queue.inProcess.add(item);
      requestAnimationFrame(() => {
        queue.inProcess.delete(item);
        events.push('finished');
      });
    });
    observer.observe(div);
  });

  await withLockedDialogHistoryPrefetch(page, async() => {
    await expect(row).toBeInViewport();
  }, 42);
  expect(await page.evaluate(() => (window as any).events)).toEqual(['finished', 'lock', 'unlock']);
});

test('loads a missing cold fixture dialog for a non-contact before pausing its preview', async({page}) => {
  await page.setContent('<div id="chatlist-container"><button class="chatlist-chat" data-peer-id="7">Other</button></div>');
  await page.evaluate(() => {
    const events: string[] = (window as any).events = [];
    let hasFixturePeer = false;
    const dialogsList = {
      sortedList: {has: (peerId: number) => peerId === 42 && hasFixturePeer},
      updateDialog() {
        throw new Error('updateDialog does not insert a missing dialog outside the loaded page');
      },
      fullReset() {
        events.push('refresh');
        hasFixturePeer = true;
        const row = document.createElement('button');
        row.className = 'chatlist-chat';
        row.dataset.peerId = '42';
        document.querySelector('#chatlist-container')!.append(row);
      }
    };
    (window as any).rootScope = {managers: {
      appUsersManager: {getContacts: async() => [7]},
      apiManager: {invokeApi: async(method: string) => {
        events.push(method);
        return {users: [{id: 7, access_hash: 'other'}, {id: 42, access_hash: 'partner'}]};
      }},
      appMessagesManager: {reloadConversationOrThrow: async(peer: any) => {
        if(peer._ !== 'inputPeerUser' || peer.access_hash !== 'partner') throw new Error('unknown fixture peer');
        const peerId = peer.user_id;
        events.push(`load:${peerId}`);
        return {peerId};
      }}
    }};
    (window as any).appDialogsManager = {xd: dialogsList, lazyLoadQueue: {
      queue: [], inProcess: new Set(), lockPromise: null as Promise<void> | null,
      lock() { events.push('lock'); this.lockPromise = Promise.resolve(); },
      unlockAndRefresh() { events.push('unlock'); this.lockPromise = null; }
    }};
  });

  await withLockedDialogHistoryPrefetch(page, async() => {
    await expect(page.locator('.chatlist-chat[data-peer-id="42"]')).toBeVisible();
  }, 42);
  expect(await page.evaluate(() => (window as any).events)).toEqual(['messages.getDialogs', 'load:42', 'refresh', 'lock', 'unlock']);
});

test('rejects a dialog page containing only other peers before measuring', async({page}) => {
  await page.evaluate(() => {
    (window as any).rootScope = {managers: {
      apiManager: {invokeApi: async() => ({users: [{id: 7, access_hash: 'other'}]})}
    }};
  });
  await expect(withLockedDialogHistoryPrefetch(page, async() => {}, 42)).rejects.toThrow('Fixture peer 42 missing');
});

test('reports a fixture dialog reload failure before starting the cold measurement', async({page}) => {
  await page.evaluate(() => {
    (window as any).rootScope = {managers: {
      apiManager: {invokeApi: async() => ({users: [{id: 42, access_hash: 'partner'}]})},
      appMessagesManager: {reloadConversationOrThrow: async() => { throw new Error('dialog reload failed'); }}
    }};
  });
  await expect(withLockedDialogHistoryPrefetch(page, async() => {}, 42)).rejects.toThrow('dialog reload failed');
});

test('drains runnable previews of replaced fixture rows and skips unseen ones before locking', async({page}) => {
  await page.setContent('<div id="chatlist-container"><button class="chatlist-chat" data-peer-id="42">Chat</button></div>');
  await page.evaluate(() => {
    const row = document.querySelector('.chatlist-chat')!;
    const item = {div: row.cloneNode(true), wasSeen: true};
    const pending = [{div: row.cloneNode(true), wasSeen: false}, item];
    const events: string[] = (window as any).events = [];
    (window as any).appDialogsManager = {lazyLoadQueue: {
      get queue() {
        if(pending.length && !events.length) {
          events.push('queued');
          requestAnimationFrame(() => {
            if(this.lockPromise) return;
            pending.pop();
            this.inProcess.add(item);
            requestAnimationFrame(() => {
              this.inProcess.delete(item);
              events.push('finished');
            });
          });
        }
        return pending;
      },
      inProcess: new Set(),
      lockPromise: null as Promise<void> | null,
      lock() { events.push('lock'); this.lockPromise = Promise.resolve(); },
      unlockAndRefresh() { events.push('unlock'); this.lockPromise = null; }
    }};
  });

  await withLockedDialogHistoryPrefetch(page, async() => {
    await page.evaluate(() => (window as any).events.push('prepare'));
  }, 42);
  expect(await page.evaluate(() => (window as any).events)).toEqual(['queued', 'finished', 'lock', 'prepare', 'unlock']);
});

test('restores a fixture row dropped after mousedown without restarting the RPC window', async({page}) => {
  await page.setContent('<div id="chatlist-container"><button class="chatlist-chat" data-peer-id="42">Chat</button></div>');
  await page.evaluate(() => {
    const row = document.querySelector('.chatlist-chat')!;
    const queue = {
      queue: [] as {div: Element}[], inProcess: new Set(), lockPromise: null as Promise<void> | null,
      lock() { this.lockPromise = Promise.resolve(); },
      unlockAndRefresh() { this.lockPromise = null; }
    };
    (window as any).appDialogsManager = {
      lazyLoadQueue: queue,
      xd: {
        sortedList: {has: () => false},
        fullReset() {
          if(!queue.lockPromise) throw new Error('unexpected reload');
          const replacement = row.cloneNode(true);
          document.querySelector('#chatlist-container')!.append(replacement);
          queue.queue.push({div: replacement as Element});
        }
      }
    };
    (window as any).rootScope = {managers: {
      apiManager: {invokeApi: async() => ({users: [{id: 42, access_hash: 'partner'}]})},
      appMessagesManager: {reloadConversationOrThrow: async() => ({peerId: 42})}
    }};
  });
  await withLockedDialogHistoryPrefetch(page, async() => {
    const row = page.locator('.chatlist-chat[data-peer-id="42"]');
    await page.evaluate(() => {
      (window as any).__teagramPerf = {started: performance.now()};
      document.querySelector('.chatlist-chat')!.addEventListener('mousedown', (event) => (event.currentTarget as Element).remove());
    });
    await startMeasurementAtClick(row, true);
    await row.hover();
    await page.mouse.down();
    await page.mouse.up();
    const firstDown = await page.evaluate(() => (window as any).__teagramPerf.rpcStartedAtMs);
    expect(Number.isFinite(firstDown)).toBe(true);
    expect(await page.evaluate(() => (window as any).__teagramPerf.clickAt)).toBeUndefined();
    await waitForPartnerDialogHistoryPrefetch(page, 42, false);
    await row.click();
    const timing = await page.evaluate(() => (window as any).__teagramPerf);
    expect(timing.rpcStartedAtMs).toBe(firstDown);
    expect(timing.clickAt).toBeGreaterThan(firstDown);
    expect(await page.evaluate(() => (window as any).appDialogsManager.lazyLoadQueue.queue.length)).toBe(1);
  }, 42);
});

test('drains another peer before a warm open and releases queued prefetch on mousedown', async({page}) => {
  await page.setContent('<button class="chatlist-chat" data-peer-id="42">Open chat</button>');
  await page.evaluate(() => {
    const queue = {
      inProcess: new Set([{div: {dataset: {peerId: '7'}}}]),
      lockPromise: null as Promise<void> | null,
      lock() { this.lockPromise = Promise.resolve(); },
      unlockAndRefresh() {
        (window as any).prefetchUnlockCalls = ((window as any).prefetchUnlockCalls || 0) + 1;
        if(this.lockPromise) (window as any).prefetchReleasedAt = performance.now();
        this.lockPromise = null;
      }
    };
    (window as any).appDialogsManager = {lazyLoadQueue: queue};
    (window as any).__teagramPerf = {started: performance.now()};
  });
  const row = page.locator('.chatlist-chat[data-peer-id="42"]');
  const opening = withLockedDialogHistoryPrefetch(page, async() => {
    await waitForDialogHistoryPrefetches(page);
    await startMeasurementAtClick(row, true, true);
    await row.click();
  });
  await expect.poll(() => page.evaluate(() => !!(window as any).appDialogsManager.lazyLoadQueue.lockPromise)).toBe(true);
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => Number.isFinite((window as any).__teagramPerf.rpcStartedAtMs))).toBe(false);
  await page.evaluate(() => (window as any).appDialogsManager.lazyLoadQueue.inProcess.clear());
  await opening;
  const result = await page.evaluate(() => ({...((window as any).__teagramPerf), prefetchReleasedAt: (window as any).prefetchReleasedAt}));
  expect(result.prefetchReleasedAtMouseDown).toBe(true);
  expect(result.prefetchReleasedAt).toBeGreaterThanOrEqual(result.rpcStartedAtMs);
  expect(result.prefetchReleasedAt).toBeLessThanOrEqual(result.clickAt);
  expect(await page.evaluate(() => (window as any).prefetchUnlockCalls)).toBe(1);
});

test('unlocks dialog prefetch when a cold chat-open measurement fails', async({page}) => {
  await page.evaluate(() => {
    const queue = {
      locked: false,
      lockPromise: null as Promise<void> | null,
      lock() { this.locked = true; this.lockPromise = Promise.resolve(); },
      unlockAndRefresh() { this.locked = false; this.lockPromise = null; }
    };
    (window as any).appDialogsManager = {lazyLoadQueue: queue};
  });
  await expect(withLockedDialogHistoryPrefetch(page, async() => {
    expect(await page.evaluate(() => (window as any).appDialogsManager.lazyLoadQueue.locked)).toBe(true);
    throw new Error('measurement failed');
  })).rejects.toThrow('measurement failed');
  expect(await page.evaluate(() => (window as any).appDialogsManager.lazyLoadQueue.locked)).toBe(false);
});

test('fails when the dialog prefetch queue does not acquire its lock', async({page}) => {
  await page.evaluate(() => {
    (window as any).appDialogsManager = {lazyLoadQueue: {lock() {}, unlockAndRefresh() {}}};
  });
  await expect(withLockedDialogHistoryPrefetch(page, async() => {})).rejects.toThrow('chat-list history prefetch could not be locked');
});

test('keeps both the cold measurement and prefetch unlock errors', async({page}) => {
  await page.evaluate(() => {
    (window as any).appDialogsManager = {lazyLoadQueue: {
      lockPromise: null as Promise<void> | null,
      lock() { this.lockPromise = Promise.resolve(); },
      unlockAndRefresh() { throw new Error('unlock failed'); }
    }};
  });
  const error = await withLockedDialogHistoryPrefetch(page, async() => { throw new Error('measurement failed'); }).catch((failure) => failure);
  expect(error.errors.map((failure: Error) => failure.message)).toEqual(['measurement failed', expect.stringContaining('unlock failed')]);
});

test('records the first visible bubble when it is mounted', async({page}) => {
  await page.setContent('<button class="chatlist-chat" data-peer-id="42">Open chat</button><main class="bubbles"></main>');
  await page.evaluate(() => {
    (window as any).__teagramPerf = {started: performance.now()};
  });
  const button = page.getByRole('button', {name: 'Open chat'});
  await startMeasurementAtClick(button);
  await button.evaluate((element) => element.addEventListener('click', () => {
    setTimeout(() => {
      const bubble = document.createElement('div');
      bubble.className = 'bubble';
      bubble.dataset.mid = '1';
      bubble.dataset.peerId = '42';
      bubble.style.cssText = 'display:block;width:10px;height:10px';
      const insertedAt = performance.now();
      document.querySelector('.bubbles')!.append(bubble);
      (window as any).__teagramPerf.insertedAt = insertedAt;
    }, 20);
  }));
  await button.click();

  const boundary = await waitForFirstVisibleBubble(page);
  const result = await page.evaluate(() => {
    const perf = (window as any).__teagramPerf;
    return {boundary: perf.firstBubbleBoundary, insertedAt: perf.insertedAt};
  });
  expect(result.boundary.domNodes).toBeGreaterThan(0);
  expect(result.boundary.domClassCounts['div.bubble']).toBe(1);
  expect(result.boundary.preInteractionMs).toBeGreaterThanOrEqual(0);
  expect(Math.abs(result.boundary.startedAtMs + result.boundary.ms - result.insertedAt)).toBeLessThan(50);
});

test('records a bubble that becomes visible after a stylesheet layout change', async({page}) => {
  await page.setContent('<style>.bubble {display:block;width:10px;height:0}</style><button class="chatlist-chat" data-peer-id="42">Open chat</button><main class="bubbles"></main>');
  await page.evaluate(() => {
    (window as any).__teagramPerf = {started: performance.now()};
  });
  const button = page.getByRole('button', {name: 'Open chat'});
  await startMeasurementAtClick(button);
  await button.evaluate((element) => element.addEventListener('click', () => {
    setTimeout(() => {
      const bubble = document.createElement('div');
      bubble.className = 'bubble';
      bubble.dataset.mid = '1';
      bubble.dataset.peerId = '42';
      document.querySelector('.bubbles')!.append(bubble);
      setTimeout(() => {
        const stylesheet = document.styleSheets[0] as CSSStyleSheet;
        stylesheet.insertRule('.bubble {height:10px}', stylesheet.cssRules.length);
      }, 20);
    }, 20);
  }));
  await button.click();

  const boundary = await waitForFirstVisibleBubble(page);
  expect(boundary.domNodes).toBeGreaterThan(0);
});

test('records a bubble that becomes visible after a stylesheet visibility change', async({page}) => {
  await page.setContent('<style>.bubble {display:block;width:10px;height:10px;visibility:hidden}</style><button class="chatlist-chat" data-peer-id="42">Open chat</button><main class="bubbles"></main>');
  await page.evaluate(() => {
    (window as any).__teagramPerf = {started: performance.now()};
  });
  const button = page.getByRole('button', {name: 'Open chat'});
  await startMeasurementAtClick(button);
  await button.evaluate((element) => element.addEventListener('click', () => {
    setTimeout(() => {
      const bubble = document.createElement('div');
      bubble.className = 'bubble';
      bubble.dataset.mid = '1';
      bubble.dataset.peerId = '42';
      document.querySelector('.bubbles')!.append(bubble);
      setTimeout(() => {
        const stylesheet = document.styleSheets[0] as CSSStyleSheet;
        stylesheet.insertRule('.bubble {visibility:visible}', stylesheet.cssRules.length);
      }, 20);
    }, 20);
  }));
  await button.click();

  const boundary = await waitForFirstVisibleBubble(page);
  expect(boundary.domNodes).toBeGreaterThan(0);
});

test('records the first visible chat-list row from the startup observer', async({page}) => {
  expect(typeof observeFirstVisibleChatList).toBe('function');
  await page.setContent('<div id="page-chats"><div id="chatlist-container"></div><div id="folders-container"></div></div>');
  await page.evaluate(() => {
    (window as any).__teagramPerf = {started: performance.now()};
  });
  await page.evaluate(observeFirstVisibleChatList);
  await page.waitForTimeout(30);
  await page.evaluate(() => {
    const snapshot = document.createElement('div');
    snapshot.className = 'chat-page-snapshot';
    const row = document.createElement('a');
    row.className = 'chatlist-chat';
    row.style.cssText = 'display:block;width:20px;height:20px';
    snapshot.append(row);
    document.getElementById('chatlist-container')?.append(snapshot);
  });
  const snapshotPaint = await waitForFirstVisibleChatList(page);
  expect(snapshotPaint.source).toBe('snapshot');
  expect(snapshotPaint.ms).toBeGreaterThanOrEqual(0);
  expect(await page.locator('.chat-page-snapshot').count()).toBe(1);

  await page.evaluate(() => {
    document.querySelector('.chat-page-snapshot')?.remove();
    const liveRow = document.createElement('a');
    liveRow.className = 'chatlist-chat';
    liveRow.style.cssText = 'display:block;width:20px;height:20px';
    document.getElementById('folders-container')?.append(liveRow);
    (window as any).__teagramPerf.started = performance.now();
    (window as any).__teagramPerf.firstVisibleChatListBoundary = undefined;
  });
  await page.evaluate(observeFirstVisibleChatList);
  const livePaint = await waitForFirstVisibleChatList(page);
  expect(livePaint.source).toBe('live');
  expect(livePaint.ms).toBeGreaterThanOrEqual(0);
});

test('records the first visible chat-list row when the observer starts before performance state', async({page}) => {
  await page.setContent('<div id="page-chats"><div id="folders-container"></div></div>');
  await page.evaluate(observeFirstVisibleChatList);
  await page.evaluate(() => {
    (window as any).__teagramPerf = {started: performance.now()};
    const row = document.createElement('a');
    row.className = 'chatlist-chat';
    row.style.cssText = 'display:block;width:20px;height:20px';
    document.getElementById('folders-container')?.append(row);
  });

  await page.waitForFunction(() => !!(window as any).__teagramPerf.firstVisibleChatListBoundary, undefined, {timeout: 1_000});
  expect(await page.evaluate(() => (window as any).__teagramPerf.firstVisibleChatListBoundary.source)).toBe('live');
});

test('records a live chat-list row directly under the chats container', async({page}) => {
  await page.setContent('<div id="page-chats"><div id="chatlist-container"></div></div>');
  await page.evaluate(() => {
    (window as any).__teagramPerf = {started: performance.now()};
    const row = document.createElement('a');
    row.className = 'chatlist-chat';
    row.style.cssText = 'display:block;width:20px;height:20px';
    document.getElementById('chatlist-container')?.append(row);
  });
  await page.evaluate(observeFirstVisibleChatList);

  await page.waitForFunction(() => !!(window as any).__teagramPerf.firstVisibleChatListBoundary, undefined, {timeout: 1_000});
  expect(await page.evaluate(() => (window as any).__teagramPerf.firstVisibleChatListBoundary.source)).toBe('live');
});

test('arms worker recording and starts the window before queued worker messages run', async({page}) => {
  const measurement = await import('./performanceMeasurement') as any;
  expect(typeof measurement.beginMeasurement).toBe('function');
  await page.evaluate(() => {
    const channel = new MessageChannel();
    const perf: any = (window as any).__teagramPerf = {started: -1, longTasks: [{startTime: 1}], frameIntervals: [1], frameWindows: [{startMs: 1, endMs: 2}]};
    channel.port1.onmessage = () => { perf.startedAtMessage = perf.started; };
    (window as any).__teagramInstallWorkerMessageAttribution = () => {
      channel.port2.postMessage('queued');
      return {spans: [] as unknown[]};
    };
    (window as any).apiManagerProxy = {};
  });
  const requests = {value: 5};
  await measurement.beginMeasurement(page, requests, true, false, true);
  await page.waitForFunction(() => (window as any).__teagramPerf.startedAtMessage !== undefined);
  const result = await page.evaluate(() => (window as any).__teagramPerf);
  expect(requests.value).toBe(0);
  expect(result.started).toBeGreaterThan(0);
  expect(result.startedAtMessage).toBe(result.started);
  expect(result.longTasks).toEqual([]);
  expect(result.frameWindows).toEqual([]);
  expect(result.workerMessages).toEqual({spans: []});
});


test('ordinary measurements do not install worker recording', async({page}) => {
  await page.evaluate(() => {
    (window as any).__teagramPerf = {};
    (window as any).__teagramInstallWorkerMessageAttribution = () => { throw new Error('recorder unexpectedly installed'); };
  });
  await beginMeasurement(page, {value: 0});
  expect(await page.evaluate(() => (window as any).__teagramPerf.workerMessages)).toBeUndefined();
});
