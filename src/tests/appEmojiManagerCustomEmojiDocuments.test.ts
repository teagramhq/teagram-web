import {describe, expect, it, vi} from 'vitest';
import {AppEmojiManager} from '@appManagers/appEmojiManager';

const makeManager = (invokeApi: (...args: any[]) => any) => {
  const manager: any = Object.create(AppEmojiManager.prototype);
  manager.apiManager = {invokeApi};
  manager.appDocsManager = {getDoc: (): undefined => undefined, saveDoc: (doc: any) => doc};
  manager.getCustomEmojiDocumentPromises = new Map();
  manager.absentCustomEmojis = new Set();
  manager.emojiGroups = {};
  manager.log = {warn: vi.fn(), error: vi.fn()};
  return manager as AppEmojiManager;
};

// answers a few times only, so that a repeated request cannot spin for ever
const answerThrice = (answer: () => Promise<any>) => {
  let requests = 0;
  return vi.fn(() => ++requests > 3 ? new Promise(() => {}) : answer());
};

// the batch is debounced: wait for its answers, not for a length of time
const settled = (results: unknown[]) => vi.waitFor(() => expect(results).toHaveLength(2));

describe('AppEmojiManager.getCustomEmojiDocument', () => {
  it('asks once for an id the server leaves out and settles it empty', async() => {
    const invokeApi = answerThrice(() => Promise.resolve([{_: 'document', id: '2'}]));
    const manager = makeManager(invokeApi);
    const results: any[] = [];

    Promise.resolve(manager.getCustomEmojiDocument('1')).then((doc) => results.push(['1', doc?.id]));
    Promise.resolve(manager.getCustomEmojiDocument('2')).then((doc) => results.push(['2', doc?.id]));
    await settled(results);

    expect(invokeApi).toHaveBeenCalledTimes(1);
    expect(results).toEqual([['1', undefined], ['2', '2']]);
    expect((manager as any).log.warn).toHaveBeenCalledExactlyOnceWith(expect.any(String), ['1']);
    expect((manager as any).log.error).not.toHaveBeenCalled();

    // the server has answered: asking again, one at a time or in a batch, is answered from memory
    await expect(Promise.resolve(manager.getCustomEmojiDocument('1'))).resolves.toBeUndefined();
    await expect(manager.getCustomEmojiDocuments(['1'])).resolves.toEqual([]);
    expect(invokeApi).toHaveBeenCalledTimes(1);
  });

  it('settles every id empty when the request fails', async() => {
    const invokeApi = answerThrice(() => Promise.reject({type: 'INTERNAL'}));
    const manager = makeManager(invokeApi);
    const results: any[] = [];

    Promise.resolve(manager.getCustomEmojiDocument('1')).then((doc) => results.push(doc));
    Promise.resolve(manager.getCustomEmojiDocument('2')).then((doc) => results.push(doc));
    await settled(results);

    expect(invokeApi).toHaveBeenCalledTimes(1);
    expect(results).toEqual([undefined, undefined]);
    expect((manager as any).log.error).toHaveBeenCalledTimes(1);
    expect((manager as any).log.warn).not.toHaveBeenCalled();

    // a failed request says nothing about the id, so it is asked for again
    await manager.getCustomEmojiDocument('1');
    expect(invokeApi).toHaveBeenCalledTimes(2);
  });
});

describe('AppEmojiManager.getCustomEmojiDocuments', () => {
  it('logs a batch that cannot be saved and settles every id empty', async() => {
    const manager: any = makeManager(answerThrice(() => Promise.resolve([{_: 'document', id: '1'}, {_: 'document', id: '2'}])));
    const error = new Error('cannot save');
    manager.appDocsManager.saveDoc = () => {
      throw error;
    };
    const results: any[] = [];

    Promise.resolve(manager.getCustomEmojiDocument('1')).then((doc) => results.push(doc));
    Promise.resolve(manager.getCustomEmojiDocument('2')).then((doc) => results.push(doc));
    await settled(results);

    expect(results).toEqual([undefined, undefined]);
    expect(manager.log.error).toHaveBeenCalledExactlyOnceWith(expect.any(String), ['1', '2'], error);
  });
});

describe('AppEmojiManager.getEmojiGroups', () => {
  it('leaves out a category whose icon the server does not have', async() => {
    const manager: any = makeManager(answerThrice(() => Promise.resolve([{_: 'document', id: '2'}])));
    manager.apiManager.invokeApiSingleProcess = ({processResult}: any) => processResult({
      groups: [{_: 'emojiGroup', title: 'Smileys', icon_emoji_id: '2', emoticons: []}]
    });

    // the client adds a premium category of its own, with an icon unknown here
    const groups = await manager.getEmojiGroups('stickers');

    expect(groups.map(({group}: any) => group.title)).toEqual(['Smileys']);
  });

  it('keeps every category when the icons cannot be fetched, and asks again next time', async() => {
    const invokeApi = vi.fn()
    .mockRejectedValueOnce({type: 'INTERNAL'})
    .mockResolvedValue([{_: 'document', id: '2'}]);
    const manager: any = makeManager(invokeApi);
    manager.apiManager.invokeApiSingleProcess = ({processResult}: any) => processResult({
      groups: [{_: 'emojiGroup', title: 'Smileys', icon_emoji_id: '2', emoticons: []}]
    });
    const titles = async() => (await manager.getEmojiGroups('stickers')).map(({group}: any) => group.title);

    expect(await titles()).toEqual(['Smileys', 'Premium']);
    expect(await titles()).toEqual(['Smileys']);
    expect(await titles()).toEqual(['Smileys']);
    expect(invokeApi).toHaveBeenCalledTimes(2);
  });

  it('asks again from either tab after both shared a failed request', async() => {
    const invokeApi = vi.fn()
    .mockRejectedValueOnce({type: 'INTERNAL'})
    .mockResolvedValue([{_: 'document', id: '2'}]);
    const manager: any = makeManager(invokeApi);
    // as the real one: whoever asks while a request is running gets that request
    const running = new Map<string, Promise<any>>();
    manager.apiManager.invokeApiSingleProcess = ({method, processResult}: any) => {
      if(!running.has(method)) {
        const groups = [{_: 'emojiGroup', title: 'Smileys', icon_emoji_id: '2', emoticons: [] as string[]}];
        running.set(method, processResult({groups}).finally(() => running.delete(method)));
      }

      return running.get(method);
    };
    const titles = async(type: string) => (await manager.getEmojiGroups(type)).map(({group}: any) => group.title);

    expect(await Promise.all([titles('esg'), titles('stickers')])).toEqual([['Smileys', 'Premium'], ['Smileys', 'Premium']]);
    expect(await titles('stickers')).toEqual(['Smileys']);
    expect(await titles('esg')).toEqual(['Smileys']);
    expect(invokeApi).toHaveBeenCalledTimes(2);
  });
});
