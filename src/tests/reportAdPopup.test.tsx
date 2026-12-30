/*
 * Reporting a message ends on a comment step that shows an animated emoji. A server may have none: the step
 * opens without the picture, and the report is sent all the same.
 */
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  toastNew: vi.fn(),
  wrapSticker: vi.fn()
}));

vi.mock('@components/animationIntersector', () => ({
  default: {checkAnimations2: vi.fn()}
}));
vi.mock('@/scss/popups.scss', () => ({}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));
// * the real one starts the app's workers as it is imported
vi.mock('@lib/apiManagerProxy', () => ({default: {}}));
vi.mock('@components/wrappers/sticker', () => ({default: mocks.wrapSticker}));
// * its list primitive is a dependency which Vitest gives a second Solid, so new tabs would never appear
vi.mock('@helpers/solid/transitionGroup', () => ({
  TransitionGroup: (props: {children: unknown}) => () => props.children
}));

import rootScope from '@lib/rootScope';
import liteMode from '@helpers/liteMode';
import PopupElement from '@components/popups/indexTsx';
import {showMessageReport} from '@components/popups/reportAd';

// * the server's own values: choosing a reason asks for a comment, which is sent under a value of its own
const REASON = new TextEncoder().encode('reason:other');
const COMMENT = new TextEncoder().encode('comment:other');
const reportMessages = vi.fn();
const getAnimatedEmojiSticker = vi.fn();

const settle = async() => {
  await vi.advanceTimersByTimeAsync(100);
  await vi.advanceTimersByTimeAsync(300);
};

const find = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);

// * open the popup and choose an option, which leads to the comment step
const openCommentStep = async() => {
  showMessageReport(-1 as PeerId, [1]);
  await settle();
  find('.popup-report-ad .row').click();
  await settle();
};

const send = async(comment?: string) => {
  if(comment) {
    const input = find('.popup-report-ad .input-field-input');
    input.textContent = comment;
    input.dispatchEvent(new Event('input'));
  }

  find('.popup-report-ad-send-button').click();
  await settle();
};

const commentStepHeight = () => find('.popup-report-ad-send-button')
.closest('.popup-report-ad-tab')
.querySelector<HTMLElement>('.popup-report-ad-tab-options').style.height;

describe('the comment step of a message report', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // * the replies of the steps in order: the options, the comment step, then the report taken
    reportMessages
    .mockResolvedValueOnce({_: 'reportResultChooseOption', title: 'Report', options: [{text: 'Other', option: REASON}]})
    .mockResolvedValueOnce({_: 'reportResultAddComment', option: COMMENT, pFlags: {optional: true}})
    .mockResolvedValue({_: 'reportResultReported'});
    rootScope.managers = {
      appMessagesManager: {reportMessages},
      appStickersManager: {
        preloadAnimatedEmojiSticker: async() => ({}),
        getAnimatedEmojiSticker
      }
    } as any;
  });

  afterEach(async() => {
    PopupElement.POPUPS.slice().forEach((popup) => popup.destroy());
    await settle();
    document.body.textContent = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  test.each(['', 'spam'])('opens without the animated emoji and sends the comment %j', async(comment) => {
    await openCommentStep();

    expect(find('.popup-report-ad-send-button')).not.toBeNull();
    expect(find('.popup-report-ad .media-sticker-wrapper')).toBeNull();
    expect(commentStepHeight()).toBe('213px'); // * the input and the caption, no room for a picture

    await send(comment);

    expect(reportMessages).toHaveBeenLastCalledWith(-1, [1], COMMENT, comment);
    expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Reported2'});
    expect(find('.popup-report-ad.active')).toBeNull();
  });

  test('is sized for the comment step with animations off', async() => {
    vi.spyOn(liteMode, 'getAnimationLevel').mockReturnValue(0);

    await openCommentStep();

    expect(commentStepHeight()).toBe('213px');
  });

  test('shows the animated emoji when the server has it', async() => {
    getAnimatedEmojiSticker.mockReturnValue({id: 1});
    mocks.wrapSticker.mockImplementation(async({div}: {div: HTMLElement}) => {
      div.classList.add('media-sticker-wrapper');
      return {render: Promise.resolve()};
    });

    await openCommentStep();

    expect(find('.popup-report-ad .media-sticker-wrapper')).not.toBeNull();
    expect(commentStepHeight()).toBe('343px');
  });

  test.each(['lookup', 'download'])('opens without the picture when the emoji %s fails', async(step) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error(step);
    if(step === 'lookup') {
      getAnimatedEmojiSticker.mockRejectedValue(error);
    } else {
      getAnimatedEmojiSticker.mockReturnValue({id: 1});
      mocks.wrapSticker.mockImplementation(async({div}: {div: HTMLElement}) => {
        div.classList.add('media-sticker-wrapper');
        const render = Promise.reject(error);
        render.catch(() => {});
        return {render};
      });
    }

    await openCommentStep();

    expect(find('.popup-report-ad .media-sticker-wrapper')).toBeNull();
    expect(commentStepHeight()).toBe('213px');
    expect(console.error).toHaveBeenCalledWith('report sticker error', error);
  });

  test('can be used again after the request fails', async() => {
    vi.spyOn(console, 'error').mockImplementation(() => {}); // * the popup logs the failure
    await openCommentStep();
    reportMessages.mockRejectedValueOnce({type: 'INTERNAL'});

    await send();

    expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
    expect(find<HTMLButtonElement>('.popup-report-ad-send-button').disabled).toBe(false);
    expect(reportMessages).toHaveBeenLastCalledWith(-1, [1], COMMENT, '');

    await send();

    expect(reportMessages).toHaveBeenCalledTimes(4);
    expect(reportMessages).toHaveBeenLastCalledWith(-1, [1], COMMENT, '');

    expect(find('.popup-report-ad.active')).toBeNull();
  });
});
