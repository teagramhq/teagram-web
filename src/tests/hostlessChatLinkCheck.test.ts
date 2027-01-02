// A chat link without a host, through the app's own opener: which connected servers are asked about
// its code.
import {afterEach, beforeAll, beforeEach, expect, it, vi} from 'vitest';
import {chatLink} from './helpers/fragmentLink';

const checkChatInvite = vi.hoisted(() => vi.fn());

vi.mock('@environment/standalone', () => ({default: false}));
vi.mock('@lib/apiManagerProxy', () => ({default: {}}));
vi.mock('@lib/appImManager', () => ({default: {}}));
vi.mock('@components/sidebarLeft', () => ({default: {}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));

let openFragmentLink: typeof import('@lib/fragmentLinkOpen').openFragmentLink;

beforeAll(async() => {
  ({openFragmentLink} = await import('@lib/fragmentLinkOpen'));
  const {default: internalLinkProcessor} = await import('@lib/internalLinkProcessor');
  (internalLinkProcessor as any).managers = {appChatInvitesManager: {checkChatInvite}};
}, 120_000);

beforeEach(() => {
  // never answered: only whether it is asked matters
  checkChatInvite.mockReset().mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
  delete (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__;
});

const open = (connected: string) => {
  (window as any).__TEAGRAM_ACTIVE_SERVER_HOST__ = connected;
  // lasts as long as the check
  void openFragmentLink(chatLink(), false);
};

it('asks server.teagram.io about a chat link without a host', async() => {
  open('server.teagram.io');

  await vi.waitFor(() => expect(checkChatInvite).toHaveBeenCalledOnce());
});

it.each([
  'server.teagram.io:443',
  'server.teagram.io.example.org',
  'notserver.teagram.io'
])('sends no messages.checkChatInvite to %s', async(host) => {
  open(host);
  // the opener decides before it waits for anything
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(checkChatInvite).not.toHaveBeenCalled();
});
