import {expect, test} from '@playwright/test';
import {captureState, setupRegistrationMocks} from './registrationMocks';

test('shows the rate-limit text on the username step, keeps the username, then the next failure', async({page}, testInfo) => {
  await setupRegistrationMocks(page, testInfo, 'open', false, false, false, false, undefined, {
    sendCodeError: 'FLOOD_WAIT_600'
  });

  await page.goto('/?noWorker=1', {waitUntil: 'domcontentloaded'});
  const auth = page.locator('#auth-pages');
  const username = auth.getByRole('textbox', {name: 'Username'});
  await expect(username).toBeVisible({timeout: 30_000});
  await username.fill('Alice_123');
  await auth.getByRole('button', {name: 'Next'}).click();

  await expect(auth.getByRole('alert')).toHaveText('Too many attempts, try again later');
  await expect(auth.getByText(/Unable to sign in/)).toHaveCount(0);
  await expect(username).toBeEnabled();
  await expect(username).toHaveValue('Alice_123');
  await expect(auth.getByRole('button', {name: 'Next'})).toBeEnabled();
  await captureState(page, testInfo, 'private-username-flood-wait');

  await page.evaluate(() => {
    (window as any).__registrationMockOptions.sendCodeError = undefined;
  });
  await auth.getByRole('button', {name: 'Next'}).click();

  await expect(auth.getByRole('alert')).toHaveText('invalid username or password');
  await expect(auth.getByText('Too many attempts, try again later')).toHaveCount(0);
  await captureState(page, testInfo, 'private-username-after-flood-wait');
});
