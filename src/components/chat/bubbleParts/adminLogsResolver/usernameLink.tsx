import {createResource, Show} from 'solid-js';
import {buildFragmentLinkURL} from '@helpers/fragmentLinkURL';
import {i18n} from '@lib/langPack';
import {logger} from '@lib/logger';
import wrapTelegramUrlToAnchor from '@lib/richTextProcessor/wrapTelegramUrlToAnchor';
import {Reply} from '@components/chat/bubbleParts/adminLogsResolver/reply';
import Space from '@components/space';

const log = logger('AdminLogResolver');

export default function AdminLogUsernameLink(props: {username: string, peerId?: PeerId, previous?: boolean}) {
  const [url] = createResource(() => props.username, async(username) => {
    try {
      return await buildFragmentLinkURL({type: 1, username});
    } catch(error) {
      log.error('Could not build admin log username URL', {username, error});
      return undefined;
    }
  });

  return (
    <Show when={url()}>
      {(link) => {
        if(props.previous) {
          return <Reply
            colorPeerId={props.peerId}
            title={i18n('AdminRecentActions.PreviousLink')}
            text={link()}
          />;
        }

        const anchor = wrapTelegramUrlToAnchor(link());
        anchor.textContent = link();
        return <>{anchor}<Space amount='0.5rem' /></>;
      }}
    </Show>
  );
}
