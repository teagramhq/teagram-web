import {afterEach, expect, it, vi} from 'vitest';
import '@helpers/peerIdPolyfill';

// * the bar over a stranger's chat keeps its buttons and pitches no Premium next to them

const mocks = vi.hoisted(() => ({
  user: {emoji_status: {_: 'emojiStatus', document_id: '1'}, pFlags: {}}
}));

vi.mock('@lib/apiManagerProxy', () => ({default: {getUser: () => mocks.user}}));
vi.mock('@lib/rootScope', () => ({default: {myId: 1, addEventListener: vi.fn(), removeEventListener: vi.fn()}}));
vi.mock('@lib/langPack', () => ({
  default: {format: (key: string) => key},
  i18n: (key: string, args: (string | Node)[] = []) => {
    const element = document.createElement('span');
    element.append(key, ...args);
    return element;
  }
}));
vi.mock('@components/confirmationPopup', () => ({default: vi.fn()}));
vi.mock('@components/popups/peer', () => ({default: vi.fn()}));
vi.mock('@components/peerTitle', () => ({default: class {}}));
vi.mock('@components/wrappers/peerTitle', () => ({default: vi.fn()}));
vi.mock('@components/toast', () => ({toastNew: vi.fn()}));
vi.mock('@components/wrappers/emojiStatus', () => ({default: async() => document.createElement('span')}));

import createChatActionsPlate from '@components/chat/actions';

let plate: ReturnType<typeof createChatActionsPlate>;

afterEach(() => {
  plate.destroy();
});

it('a stranger with an emoji status of their own gets Add Contact and Block, and no Premium link', async() => {
  // * a custom emoji that does not follow the text colour, the kind a note was written for
  const getCustomEmojiDocument = vi.fn(async() => ({attributes: [{_: 'documentAttributeCustomEmoji', pFlags: {}}]}));
  plate = createChatActionsPlate(
    {setFloating: vi.fn()} as any,
    {bubbles: {setPeerSettings: vi.fn()}} as any,
    {appEmojiManager: {getCustomEmojiDocument}} as any
  );

  plate.set(10 as PeerId, {_: 'peerSettings', pFlags: {add_contact: true, block_contact: true}} as any)();
  await new Promise((resolve) => setTimeout(resolve, 0));

  const buttons = Array.from(plate.container.querySelectorAll('.pinned-actions-primary-button-text'), (text) => text.textContent);
  expect(buttons).toEqual(['BlockUser', 'AddContact']);
  expect(plate.container.querySelector('a')).toBeNull();
  expect(plate.container.textContent).not.toContain('BoostingPremium');
});
