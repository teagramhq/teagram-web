import {expect, test} from '@playwright/test';
import {captureState, setupRegistrationMocks} from './registrationMocks';

test('shows the rate-limit text for a flood-waited password, then the credential error', async({page}, testInfo) => {
  await setupRegistrationMocks(page, testInfo, 'open', false, false, false, false, undefined, {
    passwordNeeded: true,
    checkError: 'FLOOD_WAIT_359'
  });

  await page.goto('/?noWorker=1', {waitUntil: 'domcontentloaded'});
  const auth = page.locator('#auth-pages');
  const username = auth.getByRole('textbox', {name: 'Username'});
  await expect(username).toBeVisible({timeout: 30_000});
  await username.fill('Alice_123');
  await auth.getByRole('button', {name: 'Next'}).click();

  const password = auth.locator('input[name="notsearch_password"]');
  await expect(password).toBeVisible({timeout: 30_000});
  await password.fill('mock-password');
  await auth.getByRole('button', {name: 'Next'}).click();

  const submit = auth.locator('button.btn-primary');
  await expect(submit).toHaveText('Too many attempts, try again later');
  await expect(submit).toBeEnabled();
  await expect(password).toBeEnabled();
  await expect(auth.getByText(/incorrect password/i)).toHaveCount(0);
  await captureState(page, testInfo, 'private-password-flood-wait');

  await page.evaluate(() => {
    (window as any).__registrationMockOptions.checkError = undefined;
  });
  await password.fill('mock-password');
  await submit.click();

  await expect(auth.getByRole('alert')).toHaveText('invalid username or password');
  await expect(submit).toHaveText('Next');
  await expect(auth.getByText('Too many attempts, try again later')).toHaveCount(0);
  await captureState(page, testInfo, 'private-password-credential-after-flood-wait');
});
