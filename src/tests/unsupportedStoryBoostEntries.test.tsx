import {expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import '@helpers/peerIdPolyfill';

// * what a story's menu and a way into boosting offer of the things the server cannot do

const featureUnavailable = vi.hoisted(() => vi.fn());
const mocks = vi.hoisted(() => {
  vi.stubGlobal('Worker', class Worker {
    addEventListener() {}
    removeEventListener() {}
    postMessage() {}
    start() {}
  });
  vi.stubGlobal('fetch', () => new Promise(() => {}));
  Object.defineProperty(window, 'matchMedia', {configurable: true, value: () => ({matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}})});
  return {menu: [] as {text?: string}[]};
});

vi.mock('@helpers/dom/createContextMenu', () => ({
  default: ({buttons}: {buttons: {text?: string}[]}) => {
    mocks.menu = buttons;
    return {destroy: (): void => undefined};
  }
}));
vi.mock('@components/stories/store', () => ({
  StoriesProvider: (props: any) => props.children,
  useStories: () => [{peers: [] as any[]}, {toggleSorting: (): void => undefined}]
}));
vi.mock('@components/toast', () => ({toast: vi.fn(), toastNew: vi.fn(), hideToast: vi.fn()}));
vi.mock('@components/featureUnavailableToast', () => ({default: featureUnavailable}));
vi.mock('@lib/apiManagerProxy', () => ({default: {addEventListener: vi.fn(), getState: vi.fn(async() => ({}))}}));
vi.mock('@lib/appImManager', () => ({default: {}}));
vi.mock('@components/sidebarLeft', () => ({default: {}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));
vi.mock('@components/popups/boost', () => ({default: vi.fn()}));

import StoriesList from '@components/stories/list';
import openBoosts from '@components/openBoosts';

it('the menu of my story offers no saved or archived stories', () => {
  const root = document.createElement('div');
  const element = () => document.createElement('div');
  // * the list measures what it folds into, and what that stands in
  const foldInto = element();
  element().appendChild(element()).append(foldInto);
  const dispose = render(() => (
    <StoriesList foldInto={foldInto} setScrolledOn={element()} getScrollable={element} listenWheelOn={element()} />
  ), root);

  const texts = mocks.menu.map((button) => button.text);
  expect(texts).toContain('SendMessage');
  expect(texts).not.toContain('SavedStories');
  expect(texts).not.toContain('ArchivedStories');
  dispose();
});

it('a way into boosting says the server does not have the feature, and asks it nothing', async() => {
  const createTab = vi.fn(() => ({open: vi.fn()}));
  const canViewStatistics = vi.fn(async() => true);
  const onClose = vi.fn();

  await openBoosts({
    peerId: -7 as PeerId,
    slider: {createTab, getHistory: (): any[] => []} as any,
    managers: {appProfileManager: {canViewStatistics}} as any,
    onClose
  });

  expect(featureUnavailable).toHaveBeenCalled();
  expect(canViewStatistics).not.toHaveBeenCalled();
  expect(createTab).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalled();
});
