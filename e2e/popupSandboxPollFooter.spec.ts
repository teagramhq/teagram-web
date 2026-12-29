import {expect, Page} from '@playwright/test';
import {preparePopupSandbox} from './popupSandbox.helpers';
import {test} from './workerContext';
import type {PollFooterState} from './fixtures/pollFooter';

/*
 * The line at the bottom of a poll is one label, whatever reaches the chat while it is open. A label that changes
 * crossfades into the next one, and the one that goes has to leave the document: left there, it is drawn over the
 * new one, or read out by a screen reader where nothing is seen.
 */

const FOOTER = '#poll-footer [data-poll-footer-branch]';

async function openPoll(page: Page, state: PollFooterState) {
  await preparePopupSandbox(page, false);
  await page.evaluate(async(state) => {
    const {mountPollFooter} = await window.e2eImport('/e2e/fixtures/pollFooter.ts');
    await mountPollFooter(state);
  }, state);
  await expectFooter(page, 'select_option', 'Select an option');
}

function updatePoll(page: Page, ...states: PollFooterState[]) {
  return page.evaluate(async(states) => {
    const {updatePoll} = await window.e2eImport('/e2e/fixtures/pollFooter.ts');
    updatePoll(...states);
  }, states);
}

/** The footer is in `branch`, and `label` is all it holds but the press's ripple */
async function expectFooter(page: Page, branch: string, label: string) {
  await expect(page.locator(FOOTER)).toHaveAttribute('data-poll-footer-branch', branch);
  await expect(page.locator(`${FOOTER} > :not(.c-ripple)`)).toHaveText([label]);
}

const answer = (page: Page) => page.locator('#poll-footer').getByText('yes', {exact: true}).click({force: true});

test.describe('the label at the bottom of a poll', () => {
  test.setTimeout(3 * 60_000);

  for(const multiple of [false, true]) {
    test(`is one after a vote, another member's vote and the end, ${multiple ? 'several answers' : 'one answer'}`, async({page}) => {
      await openPoll(page, {voters: 0, multiple});

      await answer(page);
      if(multiple) {
        await expectFooter(page, 'submit_vote', 'Vote');
        await page.locator(FOOTER).click();
      }
      await expectFooter(page, 'view_votes', 'View Votes (1)');

      await updatePoll(page, {voters: 2, multiple, chosen: 0});
      await expectFooter(page, 'view_votes', 'View Votes (2)');

      await updatePoll(page, {voters: 2, multiple, chosen: 0, closed: true});
      await expectFooter(page, 'view_votes', 'View Votes (2)');
    });
  }

  test('is one when the poll ends with an answer chosen and not sent', async({page}) => {
    await openPoll(page, {voters: 0, multiple: true});
    await answer(page);
    await expectFooter(page, 'submit_vote', 'Vote');

    await updatePoll(page, {voters: 0, multiple: true, closed: true});
    await expectFooter(page, 'poll_votes', 'No votes');
  });

  test('is one when your vote comes from elsewhere with an answer chosen and not sent', async({page}) => {
    await openPoll(page, {voters: 0, multiple: true, anonymous: true});
    await answer(page);
    await expectFooter(page, 'submit_vote', 'Vote');

    await updatePoll(page, {voters: 1, multiple: true, anonymous: true, chosen: 0});
    await expectFooter(page, 'poll_votes', '1 member voted');
  });

  test('is one after a vote is retracted and cast again at once', async({page}) => {
    await openPoll(page, {voters: 0});
    await answer(page);
    await expectFooter(page, 'view_votes', 'View Votes (1)');

    await updatePoll(page, {voters: 0});
    await expectFooter(page, 'select_option', 'Select an option');

    await updatePoll(page, {voters: 1, chosen: 0});
    await expectFooter(page, 'view_votes', 'View Votes (1)');

    await updatePoll(page, {voters: 0}, {voters: 1, chosen: 0});
    await expectFooter(page, 'view_votes', 'View Votes (1)');

    await updatePoll(page, {voters: 0});
    await expectFooter(page, 'select_option', 'Select an option');
  });

  test('does not draw a label overtaken on its way in over the accepted results', async({page}) => {
    await openPoll(page, {voters: 0});
    await answer(page);
    await expectFooter(page, 'view_votes', 'View Votes (1)');

    // read before the page draws a frame: the retraction's label is leaving already, not yet faded in
    const opacities = await page.evaluate(async(footer) => {
      const {updatePoll} = await window.e2eImport('/e2e/fixtures/pollFooter.ts');
      updatePoll({voters: 0}, {voters: 1, chosen: 0});
      return Array.from(document.querySelectorAll(`${footer} > :not(.c-ripple)`))
      .map((label) => [label.textContent, getComputedStyle(label).opacity]);
    }, FOOTER);
    expect(opacities).toContainEqual(['Select an option', '0']);

    await expectFooter(page, 'view_votes', 'View Votes (1)');
  });

  test('leaves no hidden label behind when two votes arrive at once', async({page}) => {
    await openPoll(page, {voters: 0});

    // read before the page draws a frame: the labels on their way out are in the document still
    const labels = await page.evaluate(async(footer) => {
      const {updatePoll} = await window.e2eImport('/e2e/fixtures/pollFooter.ts');
      updatePoll({voters: 1, chosen: 0}, {voters: 1});
      return Array.from(document.querySelectorAll<HTMLElement>(`${footer} > :not(.c-ripple)`))
      .map((label) => ({text: label.textContent, hidden: label.ariaHidden === 'true', inert: label.inert}));
    }, FOOTER);
    const shown = labels.filter((label) => !label.hidden || !label.inert);
    expect(shown).toEqual([{text: 'Select an option', hidden: false, inert: false}]);
    expect(labels.length).toBeGreaterThan(shown.length);

    await expectFooter(page, 'select_option', 'Select an option');
  });
});
