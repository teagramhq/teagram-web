import {loadChatBubbles, LOAD_CHAT_BUBBLES_TIMEOUT} from '@/tests/helpers/chatBubbles';
import '@helpers/peerIdPolyfill';
import {PEER_CHANGED_ERROR} from '@components/chat/peerChangedError';
import deferredPromise from '@helpers/cancellablePromise';

let ChatBubbles: typeof import('@components/chat/bubbles').default;

beforeAll(async() => {
  ChatBubbles = (await loadChatBubbles()).bubbles.default;
}, LOAD_CHAT_BUBBLES_TIMEOUT);

// * a private post link that is given up moves the bubbles' change number on, which is all that stops them
test('a change of peer that was given up stops at its next step', async() => {
  const peerChange = deferredPromise<void>();
  const log = Object.assign(vi.fn(), {warn: vi.fn()});
  const bubbles = Object.assign(Object.create(ChatBubbles.prototype), {
    setPeerTempId: 0,
    log: {bindPrefix: () => log},
    chat: {onChangePeer: () => peerChange, getHistoryStorage: () => ({})}
  });

  const opening = bubbles.setPeer({peerId: -42 as PeerId, lastMsgId: 2, samePeer: false, sameSearch: false});
  ++bubbles.setPeerTempId;
  peerChange.resolve();

  await expect(opening).rejects.toBe(PEER_CHANGED_ERROR);
});
