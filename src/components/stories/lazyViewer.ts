import {getOwner, onCleanup, runWithOwner} from 'solid-js';
import openWithRetry from '@components/openWithRetry';
import {toastNew} from '@components/toast';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import {getAccountSession, isSessionLeaving} from '@lib/accounts/getCurrentAccount';
import rootScope from '@lib/rootScope';

type Viewer = typeof import('./viewer');

// * the viewer is loaded for the first story opened: the chat list, which only draws the rings, does without it
let viewer: Viewer;
const loadViewer = async() => viewer ??= await import('./viewer');

/**
 * `open` with the viewer: at once when it is loaded, or else once it is - in the owner it was asked for from, whose
 * stories the viewer reads, unless that owner is gone by then. `onExit` tells the caller that none was opened after all.
 */
function withViewer(open: (viewer: Viewer) => void, onExit: () => void) {
  if(viewer) {
    open(viewer);
    return;
  }

  const owner = getOwner();
  const session = getAccountSession();
  let dropped = false;
  onCleanup(() => dropped = true);
  const canOpen = () => !dropped && !isSessionLeaving(session);
  void openWithRetry(async() => {
    const loaded = await loadViewer();
    if(!canOpen()) return false;
    runWithOwner(owner, () => open(loaded));
    return true;
  }, console.error, canOpen).then((opened) => {
    if(!opened && !dropped) onExit?.();
  });
}

export const createStoriesViewer = (props: Parameters<Viewer['createStoriesViewer']>[0]) => {
  withViewer((viewer) => viewer.createStoriesViewer(props), props.onExit);
};

export const createStoriesViewerWithProvider = (...args: Parameters<Viewer['createStoriesViewerWithProvider']>) => {
  withViewer((viewer) => viewer.createStoriesViewerWithProvider(...args), args[0].onExit);
};

export const createStoriesViewerWithPeer = (
  props: Parameters<typeof import('./openPeerStories').openPeerStories>[0],
  source?: 'notification'
) => {
  const session = getAccountSession();
  const {appStoriesManager} = bindManagersToSession(rootScope.managers);
  const canOpen = () => !isSessionLeaving(session);
  const open = async() => {
    const [{openPeerStories}, {createStoriesViewer, createStoriesViewerWithStory}] = await Promise.all([
      import('./openPeerStories'),
      loadViewer()
    ]);
    return canOpen() && openPeerStories(props, appStoriesManager, {
      canOpen, createStoriesViewer, createStoriesViewerWithStory, toastNew
    });
  };
  // Notification delivery owns retries and revalidates the recipient on each attempt.
  return source === 'notification' ? open() : openWithRetry(open, console.error, canOpen);
};
