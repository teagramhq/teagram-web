import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import '@helpers/peerIdPolyfill';
import Calls from '@components/sidebarLeft/tabs/calls';
import Scrollable from '@components/scrollable';
import ListenerSetter from '@helpers/listenerSetter';
import deferredPromise from '@helpers/cancellablePromise';

const PAGE_HEIGHT = 400;
const SCREEN_HEIGHT = 1000;

const mocks = vi.hoisted(() => ({
  tab: undefined as any,
  collect: undefined as (promise: Promise<any>) => void,
  getHistory: vi.fn()
}));

vi.mock('@components/solidJsTabs/superTabProvider', () => ({
  useSuperTab: () => [mocks.tab]
}));

vi.mock('@components/solidJsTabs/promiseCollector', () => ({
  usePromiseCollector: () => ({collect: (promise: Promise<any>) => mocks.collect(promise)})
}));

// rows are never rendered here, and the real ones bring the whole app's media loading with them
vi.mock('@components/avatarNew', () => ({AvatarNewTsx: () => ''}));
vi.mock('@components/peerTitleTsx', () => ({PeerTitleTsx: () => ''}));
vi.mock('@components/buttonMenuToggle', () => ({default: () => document.createElement('button')}));
// the page's link to the workers, which would be started as the module loads
vi.mock('@lib/apiManagerProxy', () => ({default: {}}));
vi.mock('@components/popups/deleteMessages', () => ({default: vi.fn()}));
vi.mock('@components/confirmationPopup', () => ({default: vi.fn()}));

// a server answers, or refuses, after a round trip: never within the same tick
function roundTrip<T>(settle: () => T) {
  return new Promise<T>((resolve, reject) => setTimeout(() => {
    try {
      resolve(settle());
    } catch(error) {
      reject(error);
    }
  }, 80));
}

const refuse = () => roundTrip((): never => {
  throw Object.assign(new Error('refused'), {type: 'INPUT_FILTER_INVALID'});
});

/** A full page of service messages which are not calls: it counts, but renders no row. */
const answer = ({offsetId}: {offsetId: number}) => roundTrip(() => {
  loadedPages++;
  const top = offsetId || 10000;
  return {messages: Array.from({length: 100}, (_, i) => ({_: 'message', mid: top - i - 1}))};
});

let loadedPages: number;
/** Height taken off the list by deleted rows. */
let removedHeight: number;
let dispose: () => void;

/** Mounts the tab as the slider does: it is shown once what it collected has settled. */
function open() {
  const host = document.createElement('div');
  document.body.append(host);
  const scrollable = new Scrollable(host);
  // as every slider tab does: it keeps the list measured while nothing is armed
  scrollable.attachBorderListeners(host);
  // jsdom lays nothing out: the list grows by a page at a time
  const height = () => Math.max(SCREEN_HEIGHT, loadedPages * PAGE_HEIGHT - removedHeight);
  Object.defineProperties(scrollable.container, {
    scrollHeight: {get: height},
    clientHeight: {get: () => SCREEN_HEIGHT},
    offsetHeight: {get: () => SCREEN_HEIGHT}
  });

  const shown = deferredPromise<void>();
  mocks.collect = (promise) => promise.then(() => shown.resolve());
  mocks.tab = {
    container: host,
    header: document.createElement('div'),
    scrollable,
    shown,
    listenerSetter: new ListenerSetter(),
    managers: {
      appMessagesManager: {getHistory: mocks.getHistory},
      appGroupCallsManager: {getActiveGroupCalls: () => Promise.resolve([] as any[])}
    }
  };

  const unmount = render(() => <Calls />, scrollable.container);
  const {listenerSetter} = mocks.tab;
  dispose = () => {
    unmount();
    listenerSetter.removeAll();
    scrollable.destroy();
    host.remove();
  };

  return scrollable.container;
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('Calls tab paging', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    loadedPages = 0;
    removedHeight = 0;
    mocks.getHistory.mockReset();
  });

  afterEach(() => {
    dispose();
    vi.useRealTimers();
  });

  it('sends a refused request once', async() => {
    mocks.getHistory.mockImplementation(refuse);
    open();
    await wait(10000);
    // nor does the page's own look at the list, as on a resize, try again
    window.dispatchEvent(new Event('resize'));
    await wait(10000);

    expect(mocks.getHistory).toHaveBeenCalledTimes(1);
  });

  it('loads pages until the screen is filled, and more on scrolling', async() => {
    mocks.getHistory.mockImplementation(answer);
    const container = open();
    await wait(10000);

    expect(mocks.getHistory.mock.calls.map(([options]) => options.offsetId)).toEqual([0, 9900, 9800, 9700]);

    container.scrollTop = 4 * PAGE_HEIGHT - SCREEN_HEIGHT;
    container.dispatchEvent(new Event('scroll'));
    await wait(10000);

    expect(mocks.getHistory).toHaveBeenCalledTimes(5);
  });

  const event = (type: string) => (target: HTMLElement): void => {
    target.dispatchEvent(new Event(type));
  };
  const key = (target: HTMLElement): void => {
    target.dispatchEvent(new KeyboardEvent('keydown', {key: 'PageDown'}));
  };
  // the scrollbar held by the mouse: nothing but `scroll` while it moves
  const drag = (target: HTMLElement): void => {
    target.dispatchEvent(new MouseEvent('mousedown'));
    target.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new MouseEvent('mouseup'));
  };

  it.each([
    ['wheel', event('wheel')],
    ['touchmove', event('touchmove')],
    ['scroll key', key],
    ['scrollbar drag', drag]
  ])('tries a failed page once more per %s gesture', async(_, input) => {
    mocks.getHistory.mockImplementation(refuse);
    const container = open();
    await wait(10000);

    // one gesture is many events, and the refusal arrives while it still goes on
    const gesture = async() => {
      for(let i = 0; i < 20; ++i) {
        input(container);
        await wait(16);
      }
      await wait(1000);
    };

    await gesture();
    expect(mocks.getHistory).toHaveBeenCalledTimes(2);

    await gesture();
    expect(mocks.getHistory).toHaveBeenCalledTimes(3);
  });

  it('waits for the user after a later page fails, whatever the layout does', async() => {
    mocks.getHistory.mockImplementation(answer);
    const container = open();
    await wait(10000);

    mocks.getHistory.mockImplementation(refuse);
    const bottom = 4 * PAGE_HEIGHT - SCREEN_HEIGHT;
    container.scrollTop = bottom;
    container.dispatchEvent(new Event('scroll'));
    await wait(10000);
    expect(mocks.getHistory).toHaveBeenCalledTimes(5);

    // a deleted row pulls the position back, which fires `scroll` with no input
    removedHeight = 50;
    container.scrollTop = bottom - 50;
    container.dispatchEvent(new Event('scroll'));
    // the button let go of before the page moved is no drag either
    container.dispatchEvent(new MouseEvent('mousedown'));
    window.dispatchEvent(new MouseEvent('mouseup'));
    container.dispatchEvent(new Event('scroll'));
    await wait(10000);
    expect(mocks.getHistory).toHaveBeenCalledTimes(5);

    // the list is at its new bottom, so this wheel cannot move it
    container.dispatchEvent(new Event('wheel'));
    await wait(10000);
    expect(mocks.getHistory).toHaveBeenCalledTimes(6);
  });

  it('does not take a zoom for a scroll', async() => {
    mocks.getHistory.mockImplementation(refuse);
    const container = open();
    await wait(10000);

    const touch = (type: string, fingers: number) => {
      container.dispatchEvent(Object.assign(new Event(type), {touches: new Array(fingers)}));
    };
    // ctrl + wheel is also what a trackpad pinch sends
    container.dispatchEvent(new WheelEvent('wheel', {ctrlKey: true}));
    await wait(1000);
    container.dispatchEvent(new WheelEvent('wheel', {metaKey: true}));
    await wait(1000);
    touch('touchstart', 1);
    touch('touchstart', 2);
    touch('touchmove', 2);
    await wait(1000);
    // one finger lifted: the other still moves as the pinch ends
    touch('touchmove', 1);
    await wait(10000);
    expect(mocks.getHistory).toHaveBeenCalledTimes(1);

    touch('touchstart', 1);
    touch('touchmove', 1);
    await wait(10000);
    expect(mocks.getHistory).toHaveBeenCalledTimes(2);
  });

  it('sends one new request when the tab is opened again', async() => {
    mocks.getHistory.mockImplementation(refuse);
    open();
    await wait(10000);
    dispose();

    open();
    await wait(10000);

    expect(mocks.getHistory).toHaveBeenCalledTimes(2);
  });

  it('goes on paging once a retried page is answered', async() => {
    mocks.getHistory.mockImplementationOnce(refuse).mockImplementation(answer);
    const container = open();
    await wait(10000);

    container.dispatchEvent(new Event('wheel'));
    await wait(10000);

    expect(mocks.getHistory).toHaveBeenCalledTimes(5);
  });
});
