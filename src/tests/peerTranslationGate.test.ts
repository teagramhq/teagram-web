import '@helpers/peerIdPolyfill';
import {createRoot} from 'solid-js';
import {expect, it, vi} from 'vitest';

// * whole chats are translated where the server says so: neither Premium nor a channel's own flag has a say

const peerId = -7;

vi.mock('@stores/appState', () => ({useAppState: () => [{appConfig: {translations_auto_enabled: 'enabled'}}]}));
vi.mock('@stores/appSettings', () => ({useAppSettings: () => [{translations: {enabled: true, enabledPeers: {[-7]: true}, doNotTranslate: [] as string[], peers: {}}}, vi.fn()]}));
vi.mock('@stores/fullPeers', () => ({useFullPeer: () => () => ({_: 'channelFull', pFlags: {}})}));
vi.mock('@stores/peers', () => ({usePeer: () => () => ({_: 'channel', pFlags: {}})}));
vi.mock('@stores/peerLanguage', () => ({default: () => () => 'fr'}));
vi.mock('@stores/premium', () => ({default: () => () => false}));

import usePeerTranslation from '@hooks/usePeerTranslation';

it('translates a chat for an account without Premium whose channel has auto-translation off', () => {
  createRoot((dispose) => {
    const translation = usePeerTranslation(peerId as PeerId);

    expect(translation.shouldShow()).toBe(true);
    expect(translation.enabled()).toBe(true);
    dispose();
  });
});
