import {describe, expect, it, vi} from 'vitest';
import {AppEmojiManager} from '@appManagers/appEmojiManager';

const makeManager = (invokeApi: (...args: any[]) => any) => {
  const manager: any = Object.create(AppEmojiManager.prototype);
  manager.apiManager = {invokeApi};
  manager.appDocsManager = {getDoc: (): undefined => undefined, saveDoc: (doc: any) => doc};
  manager.getCustomEmojiDocumentPromises = new Map();
  return manager as AppEmojiManager;
};

// the server leaves out the ids it does not have
describe('AppEmojiManager.getCustomEmojiDocument', () => {
  it('asks once for an unknown id and gives each id its own document', async() => {
    // answers a few times only, so that a repeated request cannot spin for ever
    let requests = 0;
    const invokeApi = vi.fn(() => ++requests > 3 ?
      new Promise(() => {}) :
      Promise.resolve([{_: 'document', id: '2'}]));
    const manager = makeManager(invokeApi);

    manager.getCustomEmojiDocument('1');
    const known = manager.getCustomEmojiDocument('2');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(invokeApi).toHaveBeenCalledTimes(1);
    await expect(known).resolves.toMatchObject({id: '2'});
  });
});
