import {expect, test} from '@playwright/test';
import {preparePopupSandbox} from './popupSandbox.helpers';

test('date picker starts at its selected month after the hidden popup is constrained', async({page}) => {
  await preparePopupSandbox(page, false);
  await page.addStyleTag({content: `
    .popup-date-picker:not(.active) .date-picker-scrollable {
      height: 100000px !important;
      max-height: none !important;
    }
    .popup-date-picker.active .date-picker-scrollable {
      height: 300px !important;
      max-height: 300px !important;
    }
  `});
  const popupStyleRequests: string[] = [];
  page.on('request', (request) => {
    if(request.url().includes('popups.scss')) popupStyleRequests.push(request.url());
  });
  await page.evaluate(() => {
    const [, setAppSettings] = (window as any).useAppSettings();
    setAppSettings('liteMode', 'motion', true);
    document.body.classList.remove('animation-level-2');
  });
  expect(await page.evaluate(() => (window as any).liteMode.getAnimationLevel())).toBe(1);

  await page.evaluate(() => {
    // @ts-expect-error The Vite dev server resolves this browser-only module URL.
    import('/src/components/popups/datePicker.tsx').then(({default: showDatePickerPopup}): void => {
      showDatePickerPopup({initDate: new Date(), onPick: (_timestamp: number): void => {}});
    });
  });

  const title = page.locator('.date-picker-month-title');
  await expect(title).toBeVisible();
  expect(popupStyleRequests).toEqual([]);
  const currentMonth = (await title.textContent())?.trim();
  await page.locator('.date-picker-prev').click();
  await expect(title).not.toHaveText(currentMonth || '', {timeout: 5_000});
});
