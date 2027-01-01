import '@/tests/mocks/chatInputIntegrationUi';
import '@helpers/peerIdPolyfill';
import {AppImManager} from '@lib/appImManager';
import rootScope from '@lib/rootScope';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import {setAccountSwitchingTo} from '@lib/accounts/getCurrentAccount';
import * as viewer from '@components/stories/lazyViewer';

const mount = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
vi.mock('@components/stories/openPeerStories', async(importOriginal) => {
  const {openPeerStories} = await importOriginal<typeof import('@components/stories/openPeerStories')>();
  return {
    openPeerStories: (...[props, stories, ui]: Parameters<typeof openPeerStories>) =>
      openPeerStories(props, stories, {...ui, createStoriesViewer: mount, createStoriesViewerWithStory: mount, toastNew: toast})
  };
});

const originalManagers = rootScope.managers;
const originalPopup = hotReloadGuard.confirmationPopup;
const getPeerStories = vi.fn();
const getStoryById = vi.fn();
const retry = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  getPeerStories.mockResolvedValue({stories: []});
  getStoryById.mockResolvedValue({id: 9});
  rootScope.managers = {appStoriesManager: {getPeerStories, getStoryById}} as any;
  hotReloadGuard.confirmationPopup = retry.mockRejectedValue('canceled');
});

afterEach(() => {
  setAccountSwitchingTo(undefined);
  rootScope.managers = originalManagers;
  hotReloadGuard.confirmationPopup = originalPopup;
  vi.restoreAllMocks();
});

function openStoryUrl() {
  const manager = new AppImManager();
  manager.log = vi.fn() as any;
  const open = vi.spyOn(viewer, 'createStoriesViewerWithPeer');
  (manager as any).onHashChangeUnsafe(true, '#/im?p=200&story=1&story_id=9');
  expect(open).toHaveBeenCalledOnce();
  return open.mock.results[0].value;
}

test.each(['peer', 'single'])('retries the same story URL after a failed %s read', async(read) => {
  const fetch = read === 'peer' ? getPeerStories : getStoryById;
  fetch.mockRejectedValueOnce(new Error('offline'));
  retry.mockResolvedValueOnce(undefined);

  await expect(openStoryUrl()).resolves.toBe(true);
  expect(retry).toHaveBeenCalledOnce();
  expect(retry).toHaveBeenCalledWith(expect.objectContaining({button: {langKey: 'MultiAccount.TryAgain'}}));
  expect(retry).toHaveBeenCalledBefore(mount);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(mount).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({peerId: 200, storyItem: {id: 9}}));
  expect(toast).not.toHaveBeenCalled();
});

test.each(['cancel', 'switch'])('stops a failed story URL open on %s', async(action) => {
  getStoryById.mockRejectedValueOnce(new Error('offline'));
  if(action === 'switch') retry.mockImplementationOnce(async() => setAccountSwitchingTo(2));
  await expect(openStoryUrl()).resolves.toBe(false);
  expect(retry).toHaveBeenCalledOnce();
  expect(getStoryById).toHaveBeenCalledOnce();
  expect(mount).not.toHaveBeenCalled();
  expect(toast).not.toHaveBeenCalled();
});

test.each([
  ['URL', 'peer'], ['URL', 'single'], ['notification', 'peer'], ['notification', 'single']
])('discards a successful %s %s read while the account is leaving', async(source, read) => {
  const delayed = read === 'peer' ? getPeerStories : getStoryById;
  let finish!: () => void;
  delayed.mockReturnValueOnce(new Promise((resolve) => {
    finish = () => resolve(read === 'peer' ? {stories: [{id: 9}]} : {id: 9});
  }));
  const opened = source === 'URL' ? openStoryUrl() : new AppImManager().openStoriesForPeer((200).toPeerId(), 9);
  await vi.waitFor(() => expect(delayed).toHaveBeenCalledOnce());
  setAccountSwitchingTo(2);
  finish();
  await expect(opened).resolves.toBe(false);
  expect(getStoryById).toHaveBeenCalledTimes(read === 'peer' ? 0 : 1);
  expect(mount).not.toHaveBeenCalled();
  expect(toast).not.toHaveBeenCalled();
  expect(retry).not.toHaveBeenCalled();
});

test('leaves a rejected story open to the notification retry handler', async() => {
  getStoryById.mockRejectedValueOnce(new Error('offline'));
  await expect(new AppImManager().openStoriesForPeer((200).toPeerId(), 9)).rejects.toThrow('offline');
  expect(retry).not.toHaveBeenCalled();
  expect(mount).not.toHaveBeenCalled();
});
