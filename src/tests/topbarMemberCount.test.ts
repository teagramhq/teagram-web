import '@helpers/peerIdPolyfill';
import ChatTopbar from '@components/chat/topbar';
import {ChatType} from '@components/chat/chatType';
import rootScope from '@lib/rootScope';

vi.mock('@lib/appImManager', () => ({AppImManager: class {}, APP_TABS: {}, default: {}}));
// * the real one starts the workers as it is imported
vi.mock('@lib/apiManagerProxy', () => ({default: {}}));

const chatId = 777 as ChatId;

function setup() {
  const setPeerStatus = vi.fn(async(options: {needClear: boolean, element: HTMLElement}) => {
    // * as the real one: a count still being fetched is painted only when no `needClear` is named
    if(options.needClear === false) return;
    return () => options.element.textContent = '2 members';
  });
  const topbar = Object.assign(Object.create(ChatTopbar.prototype), {
    chat: {
      peerId: chatId.toPeerId(true),
      type: ChatType.Chat,
      appImManager: {setPeerStatus}
    },
    subtitle: document.createElement('div')
  });

  return {topbar, status: topbar.createStatus(), setPeerStatus};
}

test('recounts the members in the header once the full chat is fetched anew', async() => {
  const {topbar, status, setPeerStatus} = setup();
  topbar.subtitle.textContent = '1 member';

  rootScope.dispatchEventSingle('chat_full_update', chatId);
  await vi.waitFor(() => expect(topbar.subtitle.textContent).toBe('2 members'));

  setPeerStatus.mockClear();
  rootScope.dispatchEventSingle('chat_full_update', 778 as ChatId);
  status.destroy();
  rootScope.dispatchEventSingle('chat_full_update', chatId);
  expect(setPeerStatus).not.toHaveBeenCalled();
});
