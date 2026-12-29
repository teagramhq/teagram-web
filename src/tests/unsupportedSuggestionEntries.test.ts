import '@helpers/peerIdPolyfill';
import {renderPendingSuggestion} from '@components/sidebarLeft/pendingSuggestion';
import rootScope from '@lib/rootScope';

// * the cards over the chat list that lead to things the server cannot do

vi.mock('@lib/apiManagerProxy', () => ({default: {getUser: (): undefined => undefined, getPeer: (): undefined => undefined}}));

const mocks = vi.hoisted(() => ({pending: [] as string[]}));

vi.mock('@stores/promo', () => ({
  usePendingSuggestions: () => () => new Set(mocks.pending),
  useDismissedSuggestions: () => () => new Set<string>(),
  usePromoDataLoaded: () => () => true
}));
vi.mock('@stores/appState', () => ({useAppState: () => [{appConfig: {}}]}));
vi.mock('@stores/chatAutomation', () => ({default: () => () => [] as unknown[]}));
vi.mock('@stores/foldersSidebar', () => ({useIsSidebarCollapsed: () => [() => false, (): void => undefined]}));
// * the other cards have nothing to ask for here
vi.mock('@components/sidebarLeft/frozenSuggestion', () => ({default: () => ({available: () => false})}));
vi.mock('@components/sidebarLeft/notificationsSuggestion', () => ({default: () => ({available: () => false})}));
vi.mock('@components/sidebarLeft/passkeySetupSuggestion', () => ({default: () => ({available: () => false})}));
vi.mock('@components/sidebarLeft/emailSetupSuggestion', () => ({default: (): void => undefined}));

const birthdayToday = {peerId: 2 as PeerId, birthday: {_: 'birthday' as const, day: 1, month: 1}};

test.each([
  ['the server asks for a birthday to be set', ['BIRTHDAY_SETUP'], [] as typeof birthdayToday[]],
  ['a contact has a birthday today', [] as string[], [birthdayToday]]
])('there is no birthday or gift card when %s', async(_, pending, today) => {
  mocks.pending = pending;
  const getStarGiftOptions = vi.fn(async(): Promise<undefined> => undefined);
  rootScope.managers = {
    appPromoManager: {
      getContactBirthdays: async() => ({contacts: today, today, yesterday: [] as any[], tomorrow: [] as any[]})
    },
    appGiftsManager: {getStarGiftOptions}
  } as any;
  document.body.replaceChildren();
  document.body.classList.remove('has-pending-suggestion');
  const root = document.createElement('div');
  document.body.append(root);

  renderPendingSuggestion(root);
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(document.body.classList.contains('has-pending-suggestion')).toBe(false);
  expect(root.textContent).toBe('');
  expect(getStarGiftOptions).not.toHaveBeenCalled();
});
