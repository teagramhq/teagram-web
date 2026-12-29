/*
 * Report in a message's menu, in a private chat and in a basic group as in a channel: chosen there, a report
 * goes through the reason and the comment step to the server.
 */
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';

vi.mock('@components/animationIntersector', () => ({
  default: {checkAnimations2: vi.fn()}
}));
vi.mock('@/scss/popups.scss', () => ({}));
vi.mock('@components/toast', () => ({toastNew: vi.fn()}));
// * the real one starts the app's workers as it is imported
vi.mock('@lib/apiManagerProxy', () => ({default: {}}));
// * its list primitive is a dependency which Vitest gives a second Solid, so new tabs would never appear
vi.mock('@helpers/solid/transitionGroup', () => ({
  TransitionGroup: (props: {children: unknown}) => () => props.children
}));

import rootScope from '@lib/rootScope';
import PopupElement from '@components/popups/indexTsx';
import ChatContextMenu from '@components/chat/contextMenu';

const MY_ID = 100 as PeerId;
const reportMessages = vi.fn();

const settle = async() => {
  await vi.advanceTimersByTimeAsync(100);
  await vi.advanceTimersByTimeAsync(300);
};

// * the Report item of the menu opened on an incoming message of this chat, if it is offered
const reportItem = async(peerId: PeerId, pFlags: {out?: true} = {}) => {
  const chat = {peerId, type: 'chat', selection: {isSelecting: false}};
  const menu = new ChatContextMenu(chat as any, {} as any) as any;
  Object.assign(menu, {message: {_: 'message', pFlags}, messagePeerId: peerId, peerId, mid: 1});
  menu.setButtons();
  const button = menu.buttons.find((button: any) => button.text === 'ReportChat');
  return await button.verify() ? button : undefined;
};

describe('Report in the message menu', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    rootScope.myId = MY_ID;
    reportMessages
    .mockResolvedValueOnce({_: 'reportResultChooseOption', title: 'Report', options: [{text: 'Other', option: new Uint8Array([1])}]})
    .mockResolvedValueOnce({_: 'reportResultAddComment', option: new Uint8Array([2]), pFlags: {optional: true}})
    .mockResolvedValue({_: 'reportResultReported'});
    rootScope.managers = {
      appMessagesManager: {reportMessages},
      appStickersManager: {
        preloadAnimatedEmojiSticker: async() => ({}),
        getAnimatedEmojiSticker: async(): Promise<undefined> => undefined
      }
    } as any;
  });

  afterEach(async() => {
    PopupElement.POPUPS.slice().forEach((popup) => popup.destroy());
    await settle();
    document.body.textContent = '';
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  test.each([
    ['a private chat', 200 as PeerId],
    ['a basic group', -300 as PeerId]
  ])('reports a message of %s', async(_, peerId) => {
    (await reportItem(peerId)).onClick();
    await settle();
    document.querySelector<HTMLElement>('.popup-report-ad .row').click();
    await settle();
    document.querySelector<HTMLElement>('.popup-report-ad-send-button').click();
    await settle();

    expect(reportMessages).toHaveBeenLastCalledWith(peerId, [1], new Uint8Array([2]), '');
    expect(document.querySelector('.popup-report-ad.active')).toBeNull();
  });

  test('is not offered for my own message or in Saved Messages', async() => {
    expect(await reportItem(200 as PeerId, {out: true})).toBeUndefined();
    expect(await reportItem(MY_ID)).toBeUndefined();
  });
});
