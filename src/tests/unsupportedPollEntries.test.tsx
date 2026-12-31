import {afterEach, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import '@helpers/peerIdPolyfill';

// * what polls and mini apps offer of the things the server cannot do

vi.hoisted(() => {
  vi.stubGlobal('Worker', class Worker {
    addEventListener() {}
    removeEventListener() {}
    start() {}
    postMessage() {}
  });
  vi.stubGlobal('fetch', () => new Promise(() => {}));
  Object.defineProperty(window, 'matchMedia', {configurable: true, value: () => ({matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}})});
});

vi.mock('@stores/appState', async(importOriginal) => ({
  ...await importOriginal<typeof import('@stores/appState')>(),
  useAppConfig: () => ({})
}));
vi.mock('@lib/appImManager', () => ({default: {}}));
vi.mock('@components/sidebarLeft', () => ({default: {}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));
vi.mock('@components/popups/createPoll/useCreatePollLimits', () => ({
  useCreatePollLimits: () => ({countriesMax: () => 10, maxExplanationLength: () => 200, maxOptions: () => 10, maxOptionLength: () => 100})
}));
vi.mock('@components/chat/inputEditor/plainField', () => ({default: () => ({destroy: (): void => undefined})}));
vi.mock('@lib/solidjs/hotReloadGuard', async() => {
  const {default: rootScope} = await import('@lib/rootScope');
  const Row: any = (props: any) => <div class="row">{props.children}</div>;
  Row.Title = Row.Subtitle = Row.RightContent = Row.CheckboxFieldToggle = (props: any) => <div>{props.children}</div>;
  Row.Icon = (): null => null;
  return {
    useHotReloadGuard: () => ({
      Row,
      rootScope,
      AppMediaViewerStatic: class {},
      TranslatableMessageTsx: (): null => null,
      DocumentTsx: (): null => null
    })
  };
});

import {PollSettingsSectionContent} from '@components/popups/createPoll/pollSettingsSectionContent';
import {CreatePollContext} from '@components/popups/createPoll/storeContext';
import {PollMessageContent} from '@components/chat/bubbleParts/pollMessageContent/PollMessageContent';
import rootScope from '@lib/rootScope';
import WebApp from '@components/webApp';

let dispose: VoidFunction;

afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
});

it('a new poll has no setting that lets voters add options', () => {
  const root = document.createElement('div');
  document.body.append(root);
  const context = {
    store: {showWhoVoted: true, countriesIso2: [] as string[]},
    setStore: (): void => undefined,
    isBroadcast: () => false
  } as any;

  dispose = render(() => (
    <CreatePollContext.Provider value={context}>
      <PollSettingsSectionContent />
    </CreatePollContext.Provider>
  ), root);

  expect(root.textContent).toContain('NewPoll.AllowMultipleAnswers');
  expect(root.textContent).not.toContain('NewPoll.AllowAddingOptions');
});

it('a poll that lets voters add options offers no "Add an Option"', async() => {
  rootScope.managers = {
    timeManager: {getServerTimeOffset: async() => 0},
    appPollsManager: {setPollVoteRestriction: (): void => undefined, getPollVoteRestriction: async(): Promise<undefined> => undefined}
  } as any;
  const text = (value: string) => ({_: 'textWithEntities' as const, text: value, entities: [] as any[]});
  const poll = {
    _: 'poll' as const,
    id: '1',
    pFlags: {open_answers: true as const, public_voters: true as const},
    question: text('Which?'),
    answers: ['One', 'Two'].map((answer, idx) => ({_: 'pollAnswer' as const, text: text(answer), option: new Uint8Array([idx])}))
  };
  const element = document.createElement('div');
  document.body.append(element);

  dispose = render(() => (
    <PollMessageContent
      element={element}
      isRegularSurface
      poll={poll as any}
      results={{_: 'pollResults', pFlags: {}}}
      media={{_: 'messageMediaPoll', poll: poll as any, results: {_: 'pollResults', pFlags: {}}}}
      message={{_: 'message', mid: 7, peerId: 2, message: '', pFlags: {}} as any}
      peerId={2 as PeerId}
      canSend={async() => true}
      loadPromises={[]}
      controls={{}}
    />
  ), element);
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(element.querySelectorAll('[data-poll-option-idx]')).toHaveLength(2);
  expect(element.textContent).not.toContain('Poll.AddAnOption');
  expect(element.querySelector('input, [contenteditable="true"]:not([role])')).toBeNull();
});

it('a mini app\'s menu reports nothing', () => {
  const texts = WebApp.prototype.getMenuButtons.call({webViewOptions: {botId: 5}} as any).map((button) => button.text);

  expect(texts).toContain('BotPrivacyPolicy');
  expect(texts).not.toContain('ReportChat');
});

it.each([
  ['neither a policy URL nor a /privacy command', {}, false],
  ['a policy URL', {privacy_policy_url: 'https://example.com/policy'}, true],
  ['a /privacy command', {commands: [{_: 'botCommand', command: 'privacy', description: 'Policy'}]}, true]
])('the menu of a mini app whose bot has %s offers Privacy Policy only if there is a policy', async(_, botInfo, offered) => {
  const webApp = {webViewOptions: {botId: 5}, getBotInfo: async() => ({_: 'botInfo', pFlags: {}, ...botInfo})};
  const item = WebApp.prototype.getMenuButtons.call(webApp as any).find((button) => button.text === 'BotPrivacyPolicy');

  expect(await item.verify()).toBe(offered);
});
