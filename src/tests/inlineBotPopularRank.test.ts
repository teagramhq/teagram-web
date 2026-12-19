import {AppInlineBotsManager} from '@appManagers/appInlineBotsManager';

describe('popular inline bot ranking', () => {
  test('a failed top peers lookup is logged and does not reject unhandled', async() => {
    const manager = new AppInlineBotsManager();
    const failure = new Error('API_FAILED');
    const log = Object.assign(vi.fn(), {warn: vi.fn(), error: vi.fn(), setPrefix: vi.fn()});
    Object.assign(manager as any, {
      appUsersManager: {getTopPeers: vi.fn(() => Promise.reject(failure))},
      appStateManager: {setKeyValueToStorage: vi.fn()},
      log
    });

    (manager as any).pushPopularBot(7 as BotId);

    await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith('failed to rank popular inline bot:', failure));
  });
});
