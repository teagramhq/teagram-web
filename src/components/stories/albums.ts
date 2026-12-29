import {StoryAlbum} from '@layer';
import rootScope from '@lib/rootScope';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import ListenerSetter from '@helpers/listenerSetter';
import wrapEmojiText from '@lib/richTextProcessor/wrapEmojiText';
import {ButtonMenuItemOptions, ButtonMenuItemOptionsVerifiable, ButtonMenuSync} from '@components/buttonMenu';
import CheckboxField from '@components/checkboxField';
import createSubmenuTrigger from '@components/createSubmenuTrigger';
import {toastNew} from '@components/toast';

// * "Add to Album": the albums of the peer, each checked when every one of the stories is in it, and
// * clicking one puts them in or takes them out
export function createAddToAlbumSubmenuTrigger(options: {
  // * read when the submenu opens: a menu built once serves whichever story it is opened on
  getPeerId: () => PeerId,
  getStoryIds: () => number[],
  getAlbums: () => MaybePromise<StoryAlbum[]>,
  verify: ButtonMenuItemOptionsVerifiable['verify'],
  listenerSetter?: ListenerSetter
}) {
  const managers = bindManagersToSession(rootScope.managers);
  return createSubmenuTrigger({
    options: {
      icon: 'folder',
      text: 'Stories.Albums.AddToAlbum',
      verify: options.verify
    },
    createSubmenu: async() => {
      const peerId = options.getPeerId();
      const storyIds = options.getStoryIds();
      const [stories, albums] = await Promise.all([
        managers.appStoriesManager.getStoriesById(peerId, storyIds),
        options.getAlbums()
      ]);

      const buttons: ButtonMenuItemOptions[] = (albums || []).map((album) => {
        const checkboxField = new CheckboxField({
          checked: stories.every((story) => {
            return story?._ === 'storyItem' && !!story.albums?.includes(album.album_id);
          })
        });

        const span = document.createElement('span');
        span.classList.add('stories-album-title');
        span.append(wrapEmojiText(album.title));

        return {
          textElement: span,
          onClick: () => {
            const wasChecked = checkboxField.checked;
            checkboxField.checked = !wasChecked;
            managers.appStoriesManager.updateAlbum(peerId, album.album_id, {
              [wasChecked ? 'deleteStories' : 'addStories']: storyIds
            }).catch(() => {
              checkboxField.checked = wasChecked;
              toastNew({langPackKey: 'Error.AnError'});
            });
          },
          checkboxField,
          noCheckboxClickListener: true,
          keepOpen: true
        };
      });

      return ButtonMenuSync({buttons, listenerSetter: options.listenerSetter});
    }
  });
}
