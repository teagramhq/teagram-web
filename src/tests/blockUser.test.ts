import {beforeEach, expect, it, vi} from 'vitest';
import '@helpers/peerIdPolyfill';

const mocks = vi.hoisted(() => ({
  confirmationPopup: vi.fn(),
  reportSpam: vi.fn(async() => {}),
  flushHistory: vi.fn(async() => {}),
  toggleBlock: vi.fn(async() => {})
}));

vi.mock('@components/confirmationPopup', () => ({default: mocks.confirmationPopup}));
vi.mock('@components/peerTitle', () => ({default: class {
  element = document.createElement('span');
}}));
vi.mock('@components/toast', () => ({toastNew: vi.fn()}));
vi.mock('@lib/rootScope', () => ({default: {managers: {
  appMessagesManager: {reportSpam: mocks.reportSpam, flushHistory: mocks.flushHistory},
  appUsersManager: {toggleBlock: mocks.toggleBlock}
}}}));
vi.mock('@lib/accounts/bindManagersToAccount', () => ({bindManagersToSession: <T>(managers: T) => managers}));

import blockUserWithConfirmation from '@components/blockUser';

const peerId = 2 as PeerId;

beforeEach(() => {
  vi.clearAllMocks();
});

it.each([
  ['only "Delete this chat" is offered and ticked', {showDelete: true}, [true], false, true],
  ['both are offered and only the chat is to be deleted', {showReport: true, showDelete: true}, [false, true], false, true],
  ['both are offered and only the report is ticked', {showReport: true, showDelete: true}, [true, false], true, false],
  ['only "Delete this chat" is offered and unticked', {showDelete: true}, [false], false, false]
])('does what is ticked when %s', async(_, shown, ticked, reports, deletes) => {
  mocks.confirmationPopup.mockResolvedValue(ticked);

  await blockUserWithConfirmation({peerId, ...shown});

  expect(mocks.toggleBlock).toHaveBeenCalledWith(peerId, true);
  expect(mocks.reportSpam).toHaveBeenCalledTimes(reports ? 1 : 0);
  // * nothing asks about the other person's copy, so it is left to them
  expect(mocks.flushHistory.mock.calls).toEqual(deletes ? [[{peerId, justClear: false, revoke: false}]] : []);
});
