import {beforeEach, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  exportGroupCallInvite: vi.fn(),
  openPicker: vi.fn()
}));

vi.mock('@lib/calls/groupCallsController', () => ({default: {inviteConferenceParticipant: vi.fn()}}));
vi.mock('@components/wrappers/peerTitle', () => ({default: vi.fn()}));
vi.mock('@components/toast', () => ({toast: vi.fn()}));

import {openConferenceInvitePicker} from '@components/groupCall/inviteParticipants';
import type GroupCallInstance from '@lib/calls/groupCallInstance';
import {
  getAccountSession,
  getCurrentAccount,
  isAccountSessionCurrent,
  setCurrentAccount
} from '@lib/accounts/getCurrentAccount';

const initialAccount = getCurrentAccount();

beforeEach(() => {
  setCurrentAccount(initialAccount);
  vi.clearAllMocks();
  mocks.openPicker.mockResolvedValue(undefined);
});

function makeInstance(accountNumber = getCurrentAccount()) {
  return {
    id: 'call-1',
    accountNumber,
    participants: Promise.resolve(new Map()),
    managers: {appGroupCallsManager: {exportGroupCallInvite: mocks.exportGroupCallInvite}}
  } as unknown as GroupCallInstance;
}

function getOptions() {
  const accountNumber = getCurrentAccount();
  const accountSession = getAccountSession();
  return {
    isStillWanted: () => isAccountSessionCurrent(accountSession, accountNumber),
    openPicker: mocks.openPicker
  };
}

it('opens the invite picker with the exported link after loading participants', async() => {
  const instance = makeInstance();
  mocks.exportGroupCallInvite.mockResolvedValueOnce('https://t.me/+listener');

  await openConferenceInvitePicker(instance, getOptions());

  expect(mocks.openPicker).toHaveBeenCalledOnce();
  expect(mocks.openPicker).toHaveBeenCalledWith(expect.objectContaining({
    participants: await instance.participants,
    link: 'https://t.me/+listener'
  }));
});

it('does not open the conference invite picker if the active account changes during export', async() => {
  const callAccount = getCurrentAccount();
  const anotherAccount = callAccount === 1 ? 2 : 1;
  let resolveExport!: (link: string) => void;
  const instance = makeInstance(callAccount);
  mocks.exportGroupCallInvite.mockReturnValueOnce(new Promise<string>((resolve) => {
    resolveExport = resolve;
  }));

  const opening = openConferenceInvitePicker(instance, getOptions());
  await vi.waitFor(() => expect(mocks.exportGroupCallInvite).toHaveBeenCalledOnce());

  setCurrentAccount(anotherAccount);
  resolveExport('https://t.me/+listener');
  await opening;

  expect(mocks.openPicker).not.toHaveBeenCalled();
});
