import {beforeEach, expect, it, vi} from 'vitest';
import '@helpers/peerIdPolyfill';

// * the chat's title is painted once the rest of the chat is ready: an edit of the peer that comes
// * meanwhile, such as a custom status brought by the history, has no element on screen to repaint

const wrapPeerTitle = vi.hoisted(() => {
  vi.stubGlobal('Worker', class Worker {});
  return vi.fn(async() => document.createElement('span'));
});

vi.mock('@components/wrappers/peerTitle', () => ({default: wrapPeerTitle}));
// * jsdom has no media queries, and one is asked as the header's imports load
vi.mock('@environment/standalone', () => ({default: false}));
vi.mock('@lib/appImManager', () => ({AppImManager: class {}, APP_TABS: {}, default: {}}));
// * the real one starts the workers as it is imported
vi.mock('@lib/apiManagerProxy', () => ({default: {}}));
vi.mock('@components/sidebarLeft', () => ({default: {}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));

import ChatTopbar from '@components/chat/topbar';
import {ChatType} from '@components/chat/chatType';
import rootScope from '@lib/rootScope';
import deferredPromise from '@helpers/cancellablePromise';

const peerId = 10 as PeerId;

// * the avatars listen for the same edit
rootScope.managers = {appAvatarsManager: {isAvatarCached: async() => false, removeFromAvatarsCache: () => {}}} as any;

const makeTopbar = () => Object.assign(Object.create(ChatTopbar.prototype), {
  chat: {type: ChatType.Chat, peerId},
  title: document.createElement('div')
});

const edit = (peerId: PeerId) => rootScope.dispatchEventSingle('peer_title_edit', {peerId});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  wrapPeerTitle.mockClear();
});

it('builds the title again when the peer changed before it was painted', async() => {
  const topbar = makeTopbar();
  const paint = await topbar.setTitleManual();
  const built = await wrapPeerTitle.mock.results[0].value;

  edit(peerId);
  paint();
  await settle();

  expect(wrapPeerTitle).toHaveBeenCalledTimes(2);
  expect(topbar.title.firstChild).not.toBe(built);
});

it('builds the title again when the peer changed while it was being built', async() => {
  const topbar = makeTopbar();
  const built = deferredPromise<HTMLSpanElement>();
  wrapPeerTitle.mockReturnValueOnce(built);
  const titled = topbar.setTitleManual();

  edit(peerId);
  built.resolve(document.createElement('span'));
  (await titled)();
  await settle();

  expect(wrapPeerTitle).toHaveBeenCalledTimes(2);
});

it.each([
  ['nothing changed', () => {}],
  ['another peer changed', () => edit(20 as PeerId)]
])('keeps the title it built when %s', async(_, change) => {
  const paint = await makeTopbar().setTitleManual();

  change();
  paint();
  await settle();

  expect(wrapPeerTitle).toHaveBeenCalledTimes(1);
});

it('leaves an edit of a painted title to the title itself', async() => {
  const paint = await makeTopbar().setTitleManual();

  paint();
  edit(peerId);
  await settle();

  expect(wrapPeerTitle).toHaveBeenCalledTimes(1);
});
