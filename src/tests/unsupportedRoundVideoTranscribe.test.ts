import '@helpers/peerIdPolyfill';
import {expect, test, vi} from 'vitest';

// * the server sells no Premium and transcribes for nobody without it

const mocks = vi.hoisted(() => ({featureUnavailable: vi.fn(), toastNew: vi.fn(), transcribeAudio: vi.fn()}));

vi.mock('@components/featureUnavailableToast', () => ({default: mocks.featureUnavailable}));
vi.mock('@components/toast', () => ({toast: vi.fn(), toastNew: mocks.toastNew, hideToast: vi.fn()}));
vi.mock('@lib/rootScope', () => ({default: {
  getPremium: () => false,
  managers: {appMessagesManager: {transcribeAudio: mocks.transcribeAudio}},
  addEventListener: vi.fn()
}}));
vi.mock('@components/appMediaPlaybackController', () => ({default: {}}));
vi.mock('@components/wrappers/document', () => ({default: vi.fn()}));
vi.mock('@components/wrappers/mediaSpoiler', () => ({onMediaSpoilerClick: vi.fn()}));
vi.mock('@components/chat/bubbleShape', () => ({getBubbleBackground: vi.fn()}));

import {wrapRoundVideoBubble} from '@components/chat/bubbleParts/roundVideoBubble';

test('Transcribe on a round video says the server does not have it, with no Premium offer', () => {
  const bubble = document.createElement('div');
  bubble.innerHTML = '<div class="bubble-content"><div class="attachment media-container"></div><span class="time"></span></div>';

  wrapRoundVideoBubble({bubble, message: {} as any, globalMediaDeferred: new Promise(() => {})});
  bubble.querySelector<HTMLElement>('.bubble-beside-button--transcribe').click();

  expect(mocks.featureUnavailable).toHaveBeenCalled();
  expect(mocks.toastNew).not.toHaveBeenCalled();
  expect(mocks.transcribeAudio).not.toHaveBeenCalled();
});
