import '@helpers/peerIdPolyfill';
import {createRoot} from 'solid-js';
import {expect, it, vi} from 'vitest';

// * whole chats are translated where the server says so: neither Premium nor a channel's own flag has a say

const peerId = -7;

const appConfig = vi.hoisted(() => ({} as {translations_auto_enabled?: string}));

vi.mock('@stores/appState', () => ({useAppState: () => [{appConfig}]}));
vi.mock('@stores/appSettings', () => ({useAppSettings: () => [{translations: {enabled: true, enabledPeers: {[-7]: true}, doNotTranslate: [] as string[], peers: {}}}, vi.fn()]}));
vi.mock('@stores/fullPeers', () => ({useFullPeer: () => () => ({_: 'channelFull', pFlags: {}})}));
vi.mock('@stores/peers', () => ({usePeer: () => () => ({_: 'channel', pFlags: {}})}));
vi.mock('@stores/peerLanguage', () => ({default: () => () => 'fr'}));
vi.mock('@stores/premium', () => ({default: () => () => false}));

import usePeerTranslation from '@hooks/usePeerTranslation';

// * read inside the root and asserted outside it: the root reports what is thrown in it instead of failing the test
const readGate = () => createRoot((dispose) => {
  const translation = usePeerTranslation(peerId as PeerId);
  const gate = {shown: translation.shouldShow(), enabled: translation.enabled()};
  dispose();
  return gate;
});

it('translates a chat for an account without Premium whose channel has auto-translation off', () => {
  appConfig.translations_auto_enabled = 'enabled';

  expect(readGate()).toEqual({shown: true, enabled: true});
});

it('offers no chat translation where the server does not translate chats by itself', () => {
  delete appConfig.translations_auto_enabled;

  expect(readGate()).toStrictEqual({shown: undefined, enabled: false});
});
