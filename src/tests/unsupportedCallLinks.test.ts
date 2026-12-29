import {beforeAll, beforeEach, expect, it, vi} from 'vitest';

// * a call link says the server does not have the feature also in a browser that cannot call

const featureUnavailable = vi.hoisted(() => vi.fn());

vi.mock('@environment/groupCallSupport', () => ({default: false}));
vi.mock('@environment/standalone', () => ({default: false}));
vi.mock('@components/toast', () => ({toast: vi.fn(), toastNew: vi.fn(), hideToast: vi.fn()}));
vi.mock('@components/featureUnavailableToast', () => ({default: featureUnavailable}));
vi.mock('@lib/apiManagerProxy', () => ({default: {}}));
vi.mock('@lib/appImManager', () => ({default: {}}));
vi.mock('@components/sidebarLeft', () => ({default: {}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));

import internalLinkProcessor from '@lib/internalLinkProcessor';

beforeAll(() => {
  internalLinkProcessor.construct({apiManager: {getConfig: async() => ({})}} as any);
});

beforeEach(() => {
  featureUnavailable.mockClear();
});

it.each([
  ['call', 'https://t.me/call/abcdefghijklmnop'],
  ['tg_call', 'tg://call?slug=abcdefghijklmnop'],
  ['tg_voicechat', 'tg://voicechat?chat_id=1&id=2']
])('the %s handler shows the message for %s', async(handler, href) => {
  const anchor = document.createElement('a');
  anchor.href = href;

  // * as a click on the link does
  await (window as any)[handler]?.(anchor);

  expect(featureUnavailable).toHaveBeenCalled();
});
