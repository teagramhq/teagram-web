import {beforeEach, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  exportGroupCallInvite: vi.fn(),
  showCallAccount: vi.fn(),
  showPickUserPopup: vi.fn(),
  pickerOptions: undefined as any,
  createCopyLinkFooter: vi.fn(),
  createInviteViaLinkRow: vi.fn(),
  copyTextToClipboard: vi.fn(),
  shareGroupCallInviteLink: vi.fn(),
  toastNew: vi.fn(),
  popup: undefined as any
}));

vi.mock('@lib/calls/callAccount', () => ({showCallAccount: mocks.showCallAccount}));
vi.mock('@components/popups/pickUser', () => ({
  default: mocks.showPickUserPopup,
  createCopyLinkFooter: mocks.createCopyLinkFooter
}));
vi.mock('@components/groupCall/inviteViaLinkRow', () => ({default: mocks.createInviteViaLinkRow}));
vi.mock('@helpers/clipboard', () => ({copyTextToClipboard: mocks.copyTextToClipboard}));
vi.mock('@components/call/shareInviteLink', () => ({default: mocks.shareGroupCallInviteLink}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));

import openConferenceInvitePicker from '@components/groupCall/openInvitePicker';
import type GroupCallInstance from '@lib/calls/groupCallInstance';
import {getCurrentAccount, setCurrentAccount} from '@lib/accounts/getCurrentAccount';

const initialAccount = getCurrentAccount();

beforeEach(() => {
  setCurrentAccount(initialAccount);
  vi.clearAllMocks();
  mocks.showCallAccount.mockResolvedValue(true);
  mocks.createCopyLinkFooter.mockReturnValue({});
  mocks.createInviteViaLinkRow.mockImplementation(() => document.createElement('div'));
  mocks.popup = {
    selector: {section: {content: {prepend: vi.fn()}}},
    middleware: {},
    hide: vi.fn()
  };
  mocks.showPickUserPopup.mockImplementation((options) => {
    mocks.pickerOptions = options;
    return mocks.popup;
  });
});

it('does not open the conference invite picker if the active account changes during export', async() => {
  const callAccount = getCurrentAccount();
  const anotherAccount = callAccount === 1 ? 2 : 1;
  let resolveExport!: (link: string) => void;
  const instance = {
    id: 'call-1',
    e2e: {},
    accountNumber: callAccount,
    participants: Promise.resolve(new Map()),
    memberWithAccessPeerIds: new Set(),
    managers: {appGroupCallsManager: {exportGroupCallInvite: mocks.exportGroupCallInvite}}
  } as unknown as GroupCallInstance;
  mocks.exportGroupCallInvite.mockReturnValueOnce(new Promise<string>((resolve) => {
    resolveExport = resolve;
  }));

  const opening = openConferenceInvitePicker(instance, {isAlive: () => true, onSelect: vi.fn()});
  await vi.waitFor(() => expect(mocks.exportGroupCallInvite).toHaveBeenCalledOnce());

  setCurrentAccount(anotherAccount);
  resolveExport('https://t.me/+listener');
  await opening;

  expect(mocks.showPickUserPopup).not.toHaveBeenCalled();
});
