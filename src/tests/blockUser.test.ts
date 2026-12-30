import {beforeEach, expect, it, vi} from 'vitest';
import '@helpers/peerIdPolyfill';

const mocks = vi.hoisted(() => ({
  confirmationPopup: vi.fn(),
  flushHistory: vi.fn(async() => {}),
  toggleBlock: vi.fn(async() => {}),
  toast: vi.fn(),
  toastNew: vi.fn(),
  words: vi.fn(async(key: string) => key)
}));

vi.mock('@components/confirmationPopup', () => ({default: mocks.confirmationPopup}));
vi.mock('@components/peerTitle', () => ({default: class {
  element = document.createElement('span');
}}));
vi.mock('@components/toast', () => ({toast: mocks.toast, toastNew: mocks.toastNew}));
vi.mock('@components/popups/serverLangPackFallback', () => ({wordLangPackString: mocks.words}));
vi.mock('@lib/rootScope', () => ({default: {managers: {
  appMessagesManager: {flushHistory: mocks.flushHistory},
  appUsersManager: {toggleBlock: mocks.toggleBlock}
}}}));

import blockUserWithConfirmation from '@components/blockUser';
import lang from '@/lang';
import {setCurrentAccount} from '@lib/accounts/getCurrentAccount';

const peerId = 2 as PeerId;

beforeEach(() => {
  vi.clearAllMocks();
  setCurrentAccount(1);
});

it.each([
  ['the chat is ticked', true],
  ['the chat is unticked', false]
])('offers no report and does what is ticked when %s', async(_, deletes) => {
  mocks.confirmationPopup.mockResolvedValue([deletes]);

  await blockUserWithConfirmation({peerId, showDelete: true});

  expect(mocks.confirmationPopup.mock.calls[0][0].checkboxes.map((box: any) => box.text)).toEqual(['DeleteThisChat']);
  expect(mocks.toggleBlock).toHaveBeenCalledWith(peerId, true);
  // * nothing asks about the other person's copy, so it is left to them
  expect(mocks.flushHistory.mock.calls).toEqual(deletes ? [[{peerId, justClear: false, revoke: false}]] : []);
});

const blockAndDelete = () => {
  mocks.confirmationPopup.mockResolvedValue([true]);
  const onConfirmed = vi.fn();
  return blockUserWithConfirmation({peerId, showDelete: true, onConfirmed});
};

it('deletes the chat only once the block holds', async() => {
  let blocked: () => void;
  mocks.toggleBlock.mockReturnValueOnce(new Promise<void>((resolve) => blocked = resolve));

  const done = blockAndDelete();
  await vi.waitFor(() => expect(mocks.toggleBlock).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve));
  expect(mocks.flushHistory).not.toHaveBeenCalled();

  blocked();
  await done;
  expect(mocks.flushHistory).toHaveBeenCalledTimes(1);
  expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'UserBlocked'});
});

it('keeps the chat and says so when the block fails', async() => {
  vi.spyOn(console, 'error').mockImplementationOnce((): void => undefined);
  const error = {type: 'INTERNAL'};
  mocks.toggleBlock.mockRejectedValueOnce(error);

  await expect(blockAndDelete()).rejects.toBe(error);

  expect(mocks.flushHistory).not.toHaveBeenCalled();
  expect(mocks.toast.mock.calls).toEqual([['Teagram.BlockFailed']]);
  expect(mocks.toastNew).not.toHaveBeenCalled();
});

it('says the chat is still there when only the deletion fails', async() => {
  vi.spyOn(console, 'error').mockImplementationOnce((): void => undefined);
  mocks.flushHistory.mockRejectedValueOnce({type: 'INTERNAL'});

  await blockAndDelete();

  expect(mocks.toast.mock.calls).toEqual([['Teagram.BlockedNotDeleted']]);
  expect(mocks.toastNew).not.toHaveBeenCalled();
});

it('still says the chat is there when the wording cannot be loaded either', async() => {
  const log = vi.spyOn(console, 'error').mockImplementation((): void => undefined);
  mocks.words.mockRejectedValue(new Error('chunk not loaded'));
  mocks.flushHistory.mockRejectedValueOnce({type: 'INTERNAL'});

  await blockAndDelete();

  expect(mocks.toast.mock.calls).toEqual([[lang['Teagram.BlockedNotDeleted']]]);
  expect(mocks.toastNew).not.toHaveBeenCalled();
  mocks.words.mockImplementation(async(key) => key);
  log.mockRestore();
});

// * what a switch of account does to a request on its way: its result, good or bad, is dropped
it.each([
  ['block', mocks.toggleBlock],
  ['deletion', mocks.flushHistory]
])('says nothing in the next account when it is switched to during the %s', async(_, request) => {
  const log = vi.spyOn(console, 'error').mockImplementation((): void => undefined);
  let drop: (error: unknown) => void;
  request.mockReturnValueOnce(new Promise<void>((resolve, reject) => drop = reject));

  const done = blockAndDelete().catch((error) => error);
  await vi.waitFor(() => expect(request).toHaveBeenCalled());
  setCurrentAccount(2);
  drop({type: 'MIDDLEWARE'});
  await done;

  expect(mocks.toast).not.toHaveBeenCalled();
  expect(mocks.toastNew).not.toHaveBeenCalled();
  log.mockRestore();
});
