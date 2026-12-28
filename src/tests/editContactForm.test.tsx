import {afterEach, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import '@helpers/peerIdPolyfill';
import ListenerSetter from '@helpers/listenerSetter';
import {simulateClickEvent} from '@helpers/dom/clickEvent';
import EditContact from '@components/sidebarRight/tabs/editContact';
import {AppUsersManager} from '@appManagers/appUsersManager';
import SearchIndex from '@lib/searchIndex';

const mocks = vi.hoisted(() => ({
  tab: undefined as any,
  collected: undefined as Promise<any>,
  toastNew: vi.fn()
}));

vi.mock('@components/solidJsTabs/superTabProvider', () => ({
  useSuperTab: () => [mocks.tab]
}));

vi.mock('@components/solidJsTabs/promiseCollector', () => ({
  usePromiseCollector: () => ({collect: (promise: Promise<any>) => mocks.collected = promise})
}));

vi.mock('@lib/rootScope', () => ({default: {myId: 1, addEventListener: vi.fn(), removeEventListener: vi.fn()}}));
vi.mock('@lib/apiManagerProxy', () => ({default: {}, apiManagerProxy: {}}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));
vi.mock('@components/popups/deleteContacts', () => ({default: vi.fn()}));
vi.mock('@components/popups/birthday', () => ({default: vi.fn(), suggestUserBirthday: vi.fn()}));
vi.mock('@components/confirmationPopup', () => ({default: vi.fn()}));
vi.mock('@components/avatarEdit', () => ({default: class {}, pickAvatarAndUpload: vi.fn()}));
vi.mock('@components/avatarNew', () => ({avatarNew: () => ({node: document.createElement('div')})}));
vi.mock('@components/emojiDropdownButton', () => ({
  default: () => ({button: document.createElement('button'), dispose: () => {}})
}));
vi.mock('@components/peerTitle', () => ({
  default: class PeerTitle {
    public element = Object.assign(document.createElement('span'), {textContent: 'Test Two'});
  }
}));
vi.mock('@components/wrappers/peerTitle', () => ({default: async() => document.createTextNode('Test Two')}));

const USER_ID = 2;

let dispose: () => void;

/** A server that stores who is a contact, and knows no contact notes. */
function createServer({isContact = false, refuseAdd = false} = {}) {
  const contacts = new Set<UserId>(isContact ? [USER_ID] : []);
  const requests: Array<{method: string, params?: any}> = [];
  // another account's phone is never sent
  const user = () => ({
    _: 'user', id: USER_ID, access_hash: '2', first_name: 'Test', last_name: 'Two',
    pFlags: contacts.has(USER_ID) ? {contact: true} : {}
  });

  const invokeApi = async(method: string, params?: any): Promise<any> => {
    requests.push({method, params});
    if(method === 'contacts.addContact' && !refuseAdd) {
      contacts.add(params.id.user_id);
      return {_: 'updates', updates: [], users: [], chats: []};
    }

    if(method === 'contacts.getContacts') {
      return {
        _: 'contacts.contacts',
        contacts: [...contacts].map((user_id) => ({_: 'contact', user_id})),
        users: contacts.size ? [user()] : []
      };
    }

    throw new Error('METHOD_NOT_FOUND');
  };

  return {invokeApi, requests, user};
}

/** The users manager of a freshly loaded page: nothing cached, everything asked of the server. */
function loadUsersManager(server: ReturnType<typeof createServer>, cached: any[] = []) {
  const manager = new AppUsersManager();
  Object.assign(manager, {
    users: Object.fromEntries(cached.map((user) => [user.id, user])),
    usernames: {},
    contactsList: new Set(),
    contactsIndex: new SearchIndex<UserId>(),
    apiManager: {invokeApi: server.invokeApi},
    apiUpdatesManager: {processUpdateMessage: () => {}},
    appProfileManager: {refreshPeerSettingsIfNeeded: () => {}},
    appStateManager: {pushToState: () => {}},
    peersStorage: {requestPeer: () => {}},
    rootScope: {myId: (1 as UserId).toPeerId(false), dispatchEvent: () => {}},
    mirrorUser: () => {},
    checkPremium: () => {},
    setUserToStateIfNeeded: () => {}
  });

  return manager;
}

/** The form as the tab opens it for a user the page already knows. */
async function openForm(options?: Parameters<typeof createServer>[0]) {
  const server = createServer(options);

  const container = document.createElement('div');
  const content = document.createElement('div');
  const scrollable = document.createElement('div');
  const title = document.createElement('div');
  container.append(title, content, scrollable);
  document.body.append(container);

  mocks.tab = {
    payload: USER_ID.toPeerId(false),
    container,
    content,
    scrollable,
    title,
    close: vi.fn(),
    listenerSetter: new ListenerSetter(),
    middlewareHelper: {get: () => Object.assign(() => true, {onClean: () => {}, onDestroy: () => {}, create: () => ({get: () => () => true, destroy: () => {}})})},
    managers: {
      appUsersManager: loadUsersManager(server, [server.user()]),
      appPrivacyManager: {
        getPrivacy: async() => [{_: 'privacyValueDisallowAll'}]
      },
      appProfileManager: {
        getProfile: async() => ({}),
        updateUserNote: () => server.invokeApi('contacts.updateContactNote')
      },
      appNotificationsManager: {
        isPeerLocalMuted: async() => false
      }
    }
  };

  dispose = render(() => <EditContact />, document.createElement('div'));
  await mocks.collected;

  const saveButton = () => container.querySelector<HTMLButtonElement>('.btn-corner.is-visible');
  return {container, server, saveButton, close: mocks.tab.close};
}

describe('the contact form', () => {
  afterEach(() => {
    dispose?.();
    document.body.replaceChildren();
    mocks.toastNew.mockClear();
  });

  it('adds a contact with one request, and Contacts lists it after a reload', async() => {
    const {container, server, saveButton, close} = await openForm();

    simulateClickEvent(saveButton());

    await vi.waitFor(() => expect(close).toHaveBeenCalled());
    // the person's own name, and no phone privacy exception
    expect(server.requests).toEqual([{
      method: 'contacts.addContact',
      params: {id: {_: 'inputUser', user_id: USER_ID, access_hash: '2'}, first_name: 'Test', last_name: 'Two'}
    }]);
    expect(mocks.toastNew).not.toHaveBeenCalled();
    // nothing is offered that the server would drop: no name, note or share-phone field
    expect(container.querySelectorAll('input, [contenteditable="true"]')).toHaveLength(0);

    expect(await loadUsersManager(server).getContacts()).toEqual([USER_ID]);
  });

  it('offers an existing contact nothing to save', async() => {
    const {container, saveButton} = await openForm({isContact: true});

    expect(container.querySelector('.avatar-edit .avatar-placeholder')).not.toBeNull();
    expect(saveButton()).toBeNull();
    expect(container.querySelectorAll('input[type="text"], [contenteditable="true"]')).toHaveLength(0);
    expect(container.querySelector('.profile-name').textContent).toBe('Test Two');
    expect(container.querySelector('.profile-subtitle')).toBeNull();
    // the notification switch is the only checkbox
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
    expect(container.querySelector('.btn-primary.danger')).not.toBeNull();
  });

  it('offers an existing contact no photo to set or suggest, and no birthday to suggest', async() => {
    const {container} = await openForm({isContact: true});

    for(const key of ['SetPhotoFor', 'SuggestPhotoFor', 'SuggestBirthdayRow']) {
      expect(container.innerHTML).not.toContain(key);
    }
    expect([...container.querySelectorAll('.btn-primary')].map((button) => button.classList.contains('danger')))
    .toEqual([true]);
  });

  it('stays open with a working button when the contact cannot be added', async() => {
    const {server, saveButton, close} = await openForm({refuseAdd: true});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    simulateClickEvent(saveButton());

    await vi.waitFor(() => expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'}));
    expect(close).not.toHaveBeenCalled();
    expect(saveButton().hasAttribute('disabled')).toBe(false);

    simulateClickEvent(saveButton());
    await vi.waitFor(() => expect(server.requests.map(({method}) => method))
    .toEqual(['contacts.addContact', 'contacts.addContact']));
  });
});
