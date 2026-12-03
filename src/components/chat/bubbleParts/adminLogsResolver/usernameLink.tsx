import {createResource, Show} from 'solid-js';
import {buildFragmentLinkURLOrReport} from '@helpers/fragmentLinkURL';
import {i18n} from '@lib/langPack';
import wrapTelegramUrlToAnchor from '@lib/richTextProcessor/wrapTelegramUrlToAnchor';
import {Reply} from '@components/chat/bubbleParts/adminLogsResolver/reply';
import reportFragmentLinkError from '@components/chat/bubbleParts/adminLogsResolver/reportFragmentLinkError';
import Space from '@components/space';

export default function AdminLogUsernameLink(props: {username: string, peerId?: PeerId, previous?: boolean}) {
  const [url] = createResource(() => props.username, (username) => buildFragmentLinkURLOrReport(() => ({type: 1, username}), reportFragmentLinkError));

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
