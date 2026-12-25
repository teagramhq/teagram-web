import {afterEach, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import '@helpers/peerIdPolyfill';
import ListenerSetter from '@helpers/listenerSetter';
import {simulateClickEvent} from '@helpers/dom/clickEvent';
import EditContact from '@components/sidebarRight/tabs/editContact';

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

/** The form as the tab opens it, over a server that keeps contacts but no notes. */
async function openForm({isContact, addContactError}: {isContact: boolean, addContactError?: Error}) {
  const requests: string[] = [];
  const request = async(method: string, error?: Error) => {
    requests.push(method);
    if(error) throw error;
  };

  const addContact = vi.fn((..._args: any[]) => request('contacts.addContact', addContactError));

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
      appUsersManager: {
        isContact: async() => isContact,
        getUser: async() => ({_: 'user', id: USER_ID, first_name: 'Test', last_name: 'Two', phone: '', pFlags: {}}),
        addContact,
        deleteContacts: async() => {}
      },
      appPrivacyManager: {
        getPrivacy: async() => [{_: 'privacyValueDisallowAll'}]
      },
      appProfileManager: {
        getProfile: async() => ({}),
        updateUserNote: () => request('contacts.updateContactNote', new Error('METHOD_NOT_FOUND'))
      },
      appNotificationsManager: {
        isPeerLocalMuted: async() => false
      }
    }
  };

  dispose = render(() => <EditContact />, document.createElement('div'));
  await mocks.collected;

  const saveButton = () => container.querySelector<HTMLButtonElement>('.btn-corner.is-visible');
  return {container, requests, addContact, saveButton, close: mocks.tab.close};
}

describe('the contact form', () => {
  afterEach(() => {
    dispose?.();
    document.body.replaceChildren();
    mocks.toastNew.mockClear();
  });

  it('adds a contact with one request to a server that keeps no notes', async() => {
    const {container, requests, addContact, saveButton, close} = await openForm({isContact: false});

    simulateClickEvent(saveButton());

    await vi.waitFor(() => expect(close).toHaveBeenCalled());
    expect(requests).toEqual(['contacts.addContact']);
    expect(addContact).toHaveBeenCalledWith(USER_ID, 'Test', 'Two', '');
    expect(mocks.toastNew).not.toHaveBeenCalled();
    // nothing is offered that the server would drop: no name, note or share-phone field
    expect(container.querySelectorAll('input, [contenteditable="true"]')).toHaveLength(0);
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

  it('stays open with a working button when the contact cannot be added', async() => {
    const {requests, saveButton, close} = await openForm({
      isContact: false,
      addContactError: new Error('INTERNAL')
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    simulateClickEvent(saveButton());

    await vi.waitFor(() => expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'}));
    expect(close).not.toHaveBeenCalled();
    expect(saveButton().hasAttribute('disabled')).toBe(false);

    simulateClickEvent(saveButton());
    await vi.waitFor(() => expect(requests).toEqual(['contacts.addContact', 'contacts.addContact']));
  });
});
