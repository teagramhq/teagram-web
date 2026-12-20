import {splitProps} from 'solid-js';
import type {AppManagers} from '@lib/managers';

export async function openPeerStories(
  props: Omit<Parameters<typeof import('./viewer').createStoriesViewer>[0], 'peers' | 'index'> & {
    peerId: PeerId,
    id?: number,
    shouldOpen?: () => boolean | Promise<boolean>
  },
  appStoriesManager: Pick<AppManagers['appStoriesManager'], 'getPeerStories' | 'getStoryById'>,
  {createStoriesViewer, createStoriesViewerWithStory, toastNew}: {
    createStoriesViewer: typeof import('./viewer').createStoriesViewer,
    createStoriesViewerWithStory: typeof import('./viewer').createStoriesViewerWithStory,
    toastNew: typeof import('@components/toast').toastNew
  }
): Promise<boolean> {
  const [, rest] = splitProps(props, ['peerId', 'id', 'shouldOpen']);
  const peerStories = await appStoriesManager.getPeerStories(props.peerId);
  if(props.shouldOpen && !await props.shouldOpen()) {
    return false;
  }

  const storyIndex = props.id ? peerStories.stories.findIndex((story) => story.id === props.id) : undefined;
  if(props.id) {
    const storyItem = await appStoriesManager.getStoryById(props.peerId, props.id, false, 'reject');
    if(props.shouldOpen && !await props.shouldOpen()) {
      return false;
    }

    if(!storyItem) {
      toastNew({langPackKey: 'Story.ExpiredToast'});
      return true;
    }

    createStoriesViewerWithStory({
      ...rest,
      peerId: props.peerId,
      storyItem,
      singleStory: true
    });
    return true;
  }

  createStoriesViewer({
    ...rest,
    peers: [{
      peerId: props.peerId,
      stories: peerStories.stories,
      maxReadId: peerStories.max_read_id,
      index: storyIndex,
      count: peerStories.stories.length
    }],
    index: 0
  });
  return true;
}
