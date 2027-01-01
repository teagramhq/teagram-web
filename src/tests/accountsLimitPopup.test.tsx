import {expect, it, vi} from 'vitest';
import '@helpers/peerIdPolyfill';

// * Cancel is the only way on from the account limit, so it has to close the dialog

vi.hoisted(() => {
  vi.stubGlobal('Worker', class Worker {});
});

vi.mock('@components/popups/wordString', () => ({default: async() => 'You have reached the limit.'}));

import showAccountsLimitPopup from '@components/sidebarLeft/accountsLimitPopup';

it('Cancel closes the account limit dialog', async() => {
  showAccountsLimitPopup();
  const popup = () => document.querySelector('.accounts-limit-popup');
  await vi.waitFor(() => expect(popup().classList).toContain('active'));

  popup().querySelector<HTMLButtonElement>('.accounts-limit__actions button').click();

  await vi.waitFor(() => expect(popup()).toBeNull());
});
