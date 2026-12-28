import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import '@helpers/peerIdPolyfill';

const mocks = vi.hoisted(() => ({
  chat: undefined as any,
  collected: [] as Promise<void>[],
  confirm: vi.fn(),
  copy: vi.fn(),
  share: vi.fn(),
  listeners: new Map<string, Set<(value: any) => void>>(),
  logError: vi.fn(),
  menus: [] as any[],
  publicLink: vi.fn(),
  serverUsernames: undefined as any,
  tab: undefined as any,
  toastNew: vi.fn(),
  usernameField: undefined as any
}));

vi.mock('@lib/rootScope', () => ({
  default: {
    addEventListener: (event: string, callback: (value: any) => void) => {
      const listeners = mocks.listeners.get(event) ?? new Set();
      listeners.add(callback);
      mocks.listeners.set(event, listeners);
    },
    removeEventListener: (event: string, callback: (value: any) => void) => {
      mocks.listeners.get(event)?.delete(callback);
    },
    dispatchEvent: (event: string, value: any) => {
      mocks.listeners.get(event)?.forEach((callback) => callback(value));
    },
    dispatchEventSingle: (event: string, value: any) => {
      mocks.listeners.get(event)?.forEach((callback) => callback(value));
    }
  }
}));
vi.mock('@lib/logger', () => ({
  logger: () => Object.assign(vi.fn(), {error: mocks.logError, warn: vi.fn(), bindPrefix: () => vi.fn()}),
  LogTypes: {}
}));
vi.mock('@components/solidJsTabs/superTabProvider', () => ({useSuperTab: () => [mocks.tab]}));
vi.mock('@components/solidJsTabs/promiseCollector', () => ({
  usePromiseCollector: () => ({collect: (promise: Promise<void>) => mocks.collected.push(promise)})
}));
vi.mock('@lib/solidjs/hotReloadGuard', () => ({
  useHotReloadGuard: () => ({apiManagerProxy: {getChat: () => mocks.chat}})
}));
vi.mock('@lib/langPack', () => ({
  i18n: (key: string) => {
    const element = document.createElement('span');
    element.textContent = key;
    return element;
  }
}));
vi.mock('@lib/lottie/lottieLoader', () => ({default: {waitForFirstFrame: vi.fn()}}));
vi.mock('@components/confirmationPopup', () => ({default: mocks.confirm}));
vi.mock('@components/toast', () => ({toastNew: mocks.toastNew}));
vi.mock('@components/button', () => ({
  default: (_className: string, options: {text?: string} = {}) => {
    const button = document.createElement('button');
    const text = document.createElement('span');
    text.textContent = options.text ?? '';
    button.append(text);
    return button;
  }
}));
vi.mock('@components/buttonCorner', () => ({default: () => document.createElement('button')}));
vi.mock('@components/buttonIcon', () => ({default: () => document.createElement('button')}));
vi.mock('@components/buttonMenuToggle', () => ({
  default: ({buttons}: any) => {
    mocks.menus.push(buttons);
    return document.createElement('button');
  }
}));
vi.mock('@components/section', () => ({
  default: (props: any) => (
    <section>
      {props.children}
      <div class="caption" ref={props.captionRef}>{props.caption !== true && props.caption}</div>
    </section>
  )
}));
vi.mock('@components/rowTsx', () => {
  const Row: any = (props: any) => <div class="row" onClick={props.clickable}>{props.children}</div>;
  Row.Title = (props: any) => <div class="row-title">{props.children}</div>;
  Row.Subtitle = (props: any) => <div>{props.children}</div>;
  Row.CheckboxFieldToggle = (props: any) => <div>{props.children}</div>;
  return {default: Row};
});
vi.mock('@components/radioFormTsx', () => ({
  default: (props: any) => (
    <form>
      {props.values.map((value: any) => (
        <button
          type="button"
          data-value={value.value}
          aria-pressed={props.selected === value.value}
          onClick={() => props.onChange(value.value)}
        >
          {value.subtitle}
        </button>
      ))}
    </form>
  )
}));
vi.mock('@components/checkboxFieldTsx', () => ({default: (): null => null}));
vi.mock('@components/usernamesSection', () => ({default: (): null => null}));
vi.mock('@components/usernameInputField', () => ({
  UsernameInputField: class {
    container = document.createElement('div');
    input = document.createElement('div');
    value = '';
    originalValue = '';
    error: unknown;
    constructor() { mocks.usernameField = this; }
    setOriginalValue(value: string) { this.originalValue = this.value = value; }
    isValidToChange() { return this.value !== this.originalValue; }
    getValue() { return this.value; }
  }
}));
vi.mock('@components/sidebarLeft/tabs/purchaseUsernameCaption', () => ({
  purchaseUsernameCaption: () => ({setUsername: vi.fn(), element: document.createElement('p')})
}));
vi.mock('@components/popups/channelsTooMuch', () => ({handleChannelsTooMuch: vi.fn()}));
vi.mock('@components/popups/shareUrl', () => ({default: mocks.share}));
vi.mock('@helpers/clipboard', () => ({copyTextToClipboard: mocks.copy}));
vi.mock('@components/appSelectPeers', () => ({default: class {}}));
vi.mock('@components/putPreloader', () => ({setButtonLoader: vi.fn()}));
vi.mock('@components/ripple', () => ({default: vi.fn()}));
vi.mock('@components/middleEllipsis', () => ({
  MiddleEllipsisElement: {create: () => document.createElement('span')}
}));
vi.mock('@helpers/fragmentLinkURL', () => ({buildFragmentLinkURLOrReport: mocks.publicLink}));

import {AppProfileManager} from '@appManagers/appProfileManager';
import ChatType from '@components/sidebarRight/tabs/chatType';
import ChatInviteLinks from '@components/sidebarRight/tabs/chatInviteLinks';
import {CLICK_EVENT_NAME} from '@helpers/dom/clickEvent';
import ListenerSetter from '@helpers/listenerSetter';
import {getMiddleware} from '@helpers/middleware';
import rootScope from '@lib/rootScope';
import {createFragmentLink, encodeFragmentLink} from '@lib/fragmentLink';

const CHAT_ID = 7 as ChatId;

const inviteLink = (byte: number) => {
  const link = createFragmentLink({type: 4, hash: new Uint8Array(16).fill(byte)});
  return `https://web.teagram.io/${encodeFragmentLink(link)}`;
};

const OLD = inviteLink(1);
const OLDER = inviteLink(2);
const NEW = inviteLink(3);
const STILL_WORKS = 'Teagram.InviteLink.StillWorks';

// the server holds the links, and the manager reads them into its cached full chat
function createServer(link?: string) {
  const server = {
    link,
    calls: [] as string[],
    revoked: [] as string[],
    read: undefined as () => Promise<void>,
    revoke: undefined as () => void,
    create: undefined as () => Promise<void>
  };
  const fullChat: any = {_: 'channelFull', pFlags: {}};
  const manager = new AppProfileManager() as any;
  manager.rootScope = rootScope;
  const save = (newLink: string) => {
    fullChat.exported_invite = newLink ? {_: 'chatInviteExported', link: newLink, pFlags: {}} : undefined;
    rootScope.dispatchEvent('chat_full_update', CHAT_ID);
  };

  Object.assign(manager, {
    log: {error: vi.fn()},
    appChatsManager: {
      getChat: () => mocks.chat,
      getChannelInput: (): any => ({_: 'inputChannel'}),
      isChannel: () => true,
      isCommunity: () => false
    },
    appMessagesManager: {
      getChannelAvailableMinIdRequestGeneration: () => 0,
      applyChannelAvailableMinId: vi.fn()
    },
    appPeersManager: {getInputPeerById: (): any => ({_: 'inputPeerChannel'})},
    apiManager: {
      invokeApi: async(method: string, params: any) => {
        server.calls.push(method);
        if(method === 'messages.exportChatInvite') {
          await server.create?.();
          server.link = NEW;
          return {_: 'chatInviteExported', link: NEW, pFlags: {}};
        }

        server.revoked.push(params.hash);
        if(server.revoke) server.revoke();
        else if(server.link === params.hash) server.link = undefined;
        return true;
      },
      invokeApiSingleProcess: async({processResult}: any) => {
        server.calls.push('read');
        await server.read?.();
        return processResult({full_chat: {
          _: 'channelFull',
          exported_invite: server.link ? {_: 'chatInviteExported', link: server.link, pFlags: {}} : undefined
        }});
      }
    },
    saveFullPeerResult: (_peerId: PeerId, result: any) => {
      // * the answer brings the chat as the server has it
      if(mocks.serverUsernames) {
        mocks.chat.usernames = mocks.serverUsernames;
        rootScope.dispatchEvent('chat_update', CHAT_ID);
      }
      save(result.full_chat.exported_invite?.link);
      return fullChat;
    },
    getCachedFullChat: async() => fullChat,
    modifyCachedFullChat: (_id: ChatId, modify: (full: any) => void) => {
      modify(fullChat);
      rootScope.dispatchEvent('chat_full_update', CHAT_ID);
    },
    expireCachedFullChat: vi.fn()
  });

  return {server, manager: manager as AppProfileManager, fullChat, save};
}

type Screen = {
  element: HTMLElement,
  title: () => string,
  link: () => string,
  revoke: () => void,
  canRevoke: () => boolean,
  caption: () => string
};

const disposers: VoidFunction[] = [];

async function open(component: typeof ChatType, profileManager: AppProfileManager): Promise<Screen> {
  const scrollable = document.createElement('div');
  const container = document.createElement('div');
  const content = document.createElement('div');
  document.body.append(scrollable);
  const middlewareHelper = getMiddleware();
  const listenerSetter = new ListenerSetter();
  const menuIndex = mocks.menus.length;

  mocks.tab = {
    container,
    content,
    title: document.createElement('div'),
    scrollable: {append: (...nodes: Node[]) => scrollable.append(...nodes)},
    slider: {},
    listenerSetter,
    middlewareHelper,
    payload: {
      chatId: CHAT_ID,
      chatFull: {_: 'channelFull', pFlags: {}},
      p: {animationData: Promise.resolve(() => Promise.resolve({}))}
    },
    managers: {
      appChatsManager: {
        getChat: async() => mocks.chat,
        isBroadcast: async() => !!mocks.chat.pFlags.broadcast
      },
      appProfileManager: profileManager,
      appUsersManager: {}
    },
    close: vi.fn()
  };
  const root = document.createElement('div');
  const {title} = mocks.tab;
  const dispose = render(() => component({}), root);
  await mocks.collected[mocks.collected.length - 1];
  disposers.push(() => {
    dispose();
    listenerSetter.removeAll();
    middlewareHelper.destroy();
    scrollable.remove();
  });

  const menuRevoke = () => mocks.menus[menuIndex]?.find((button: any) => button.text === 'RevokeLink');
  const rowRevoke = () => Array.from(scrollable.querySelectorAll('button'))
  .find((button) => button.textContent === 'RevokeLink');

  return {
    element: scrollable,
    title: () => title.textContent,
    link: () => Array.from(scrollable.querySelectorAll('.row-title, .invite-link-text'))
    .map((element) => element.textContent)
    .find((text) => text.includes('#~')),
    revoke: () => component === ChatType ?
      rowRevoke().dispatchEvent(new MouseEvent(CLICK_EVENT_NAME, {bubbles: true})) :
      menuRevoke().onClick(),
    canRevoke: () => component === ChatType ? !!rowRevoke() : !!menuRevoke()?.verify(),
    caption: () => scrollable.textContent
  };
}

// an InviteLink drops the scheme of what it shows
const shown = (component: typeof ChatType, link: string) => component === ChatType ? link : link.split('//')[1];

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const exports = (calls: string[]) => calls.filter((call) => call === 'messages.exportChatInvite').length;

beforeEach(() => {
  mocks.chat = {_: 'channel', id: CHAT_ID, pFlags: {creator: true, broadcast: true}};
  mocks.collected.length = 0;
  mocks.menus.length = 0;
  mocks.listeners.clear();
  mocks.confirm.mockReset().mockResolvedValue(undefined);
  mocks.toastNew.mockReset();
  mocks.copy.mockReset();
  mocks.share.mockReset();
  mocks.logError.mockReset();
  mocks.serverUsernames = undefined;
  mocks.publicLink.mockReset().mockResolvedValue('https://web.teagram.io/#~username');
});

afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
});

describe.each([
  ['Channel Type', ChatType],
  ['Invite Links', ChatInviteLinks]
])('%s of a private channel', (_name, component) => {
  it('creates a link for a channel without one and shows it', async() => {
    const {server, manager} = createServer();

    const screen = await open(component, manager);
    await settle();

    expect(screen.link()).toBe(shown(component, NEW));
    expect(screen.canRevoke()).toBe(true);
    expect(exports(server.calls)).toBe(1);
    // * nothing the server cannot do is offered
    expect(screen.element.textContent).not.toMatch(/CreateNewLink|InviteLinks\.Additional|RevokedLinks|JoinRequest/);
  });

  it('opens without a link or revocation when the server does not answer', async() => {
    const {server, manager} = createServer(OLD);
    server.read = () => Promise.reject({type: 'INTERNAL'});

    const screen = await open(component, manager);
    await settle();

    expect(screen.link()).toBeUndefined();
    expect(screen.canRevoke()).toBe(false);
    expect(exports(server.calls)).toBe(0);
    expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
    expect(mocks.logError.mock.calls).toEqual([[expect.any(String), 'INTERNAL']]);
  });

  it('says that an error occurred when the link cannot be created', async() => {
    const {server, manager} = createServer();
    server.create = () => Promise.reject({type: 'FLOOD_WAIT_60'});

    const screen = await open(component, manager);
    await settle();

    expect(screen.link()).toBeUndefined();
    expect(screen.canRevoke()).toBe(false);
    expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
  });

  it('revokes the shown link before it asks for a new one', async() => {
    const {server, manager} = createServer(OLD);
    const screen = await open(component, manager);
    await settle();
    server.calls.length = 0;

    screen.revoke();
    await settle();

    expect(server.revoked).toEqual([OLD]);
    expect(server.calls).toEqual(['messages.revokeExportedChatInvite', 'read', 'messages.exportChatInvite']);
    expect(screen.link()).toBe(shown(component, NEW));
    expect(screen.caption()).not.toContain(STILL_WORKS);
    expect(mocks.toastNew).not.toHaveBeenCalled();
  });

  it('says that the link was revoked when no new one can be created', async() => {
    const {server, manager} = createServer(OLD);
    server.create = () => Promise.reject({type: 'FLOOD_WAIT_60'});
    const screen = await open(component, manager);
    await settle();

    screen.revoke();
    await settle();

    expect(server.revoked).toEqual([OLD]);
    expect(screen.link()).toBeUndefined();
    expect(screen.canRevoke()).toBe(false);
    expect(mocks.toastNew.mock.calls).toEqual([[{langPackKey: 'Teagram.InviteLink.RevokedNoNew'}]]);
  });

  it('says that another link coming up is one that still works', async() => {
    const {server, manager} = createServer(OLD);
    server.revoke = () => { server.link = OLDER; };
    const screen = await open(component, manager);
    await settle();

    screen.revoke();
    await settle();

    expect(screen.link()).toBe(shown(component, OLDER));
    expect(screen.caption()).toContain(STILL_WORKS);
    expect(exports(server.calls)).toBe(0);

    server.revoke = undefined;
    screen.revoke();
    await settle();

    expect(screen.link()).toBe(shown(component, NEW));
    expect(screen.caption()).not.toContain(STILL_WORKS);
  });

  it.each([
    ['the server answers true but still carries it', (server: any) => { server.revoke = () => {}; }],
    ['the fresh answer fails', (server: any) => { server.read = () => Promise.reject({type: 'INTERNAL'}); }],
    ['the fresh answer cannot be read', (server: any) => {
      server.revoke = () => { server.link = 'https://web.teagram.io/#~!'; };
    }]
  ])('keeps the link and creates nothing when %s', async(_case, breakIt) => {
    const {server, manager} = createServer(OLD);
    const screen = await open(component, manager);
    await settle();
    breakIt(server);

    screen.revoke();
    await settle();

    expect(screen.link()).toBe(shown(component, OLD));
    expect(screen.canRevoke()).toBe(true);
    expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
    expect(exports(server.calls)).toBe(0);
    // * the failure leaves a trace, without the link
    expect(mocks.logError).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mocks.logError.mock.calls)).not.toContain('#~');
  });

  it('revokes the confirmed link even when another one shows meanwhile', async() => {
    const {server, manager, save} = createServer(OLD);
    let confirm: () => void;
    mocks.confirm.mockReturnValue(new Promise<void>((resolve) => { confirm = resolve; }));
    const screen = await open(component, manager);
    await settle();

    screen.revoke();
    server.link = OLDER;
    save(OLDER);
    await settle();
    expect(screen.link()).toBe(shown(component, OLDER));

    confirm();
    await settle();

    expect(server.revoked).toEqual([OLD]);
    expect(screen.link()).toBe(shown(component, OLDER));
    expect(screen.caption()).toContain(STILL_WORKS);
  });

  it('does nothing when the confirmation is cancelled', async() => {
    const {server, manager} = createServer(OLD);
    mocks.confirm.mockRejectedValue(undefined);
    const screen = await open(component, manager);
    await settle();

    screen.revoke();
    await settle();

    expect(server.revoked).toEqual([]);
    expect(screen.link()).toBe(shown(component, OLD));
  });
});

describe.each([
  ['Channel Type', ChatType],
  ['Invite Links', ChatInviteLinks]
])('%s after a failure that has no type', (_name, component) => {
  it('logs its name, and none of its message', async() => {
    const {server, manager} = createServer(OLD);
    server.read = () => Promise.reject(new TypeError(OLD));

    await open(component, manager);
    await settle();

    expect(mocks.logError.mock.calls).toEqual([[expect.any(String), 'TypeError']]);
  });
});

describe.each([
  ['Channel Type', ChatType],
  ['Invite Links', ChatInviteLinks]
])('%s that cannot follow a change of the chat', (_name, component) => {
  it('logs the failure', async() => {
    const {manager} = createServer(OLD);
    await open(component, manager);
    await settle();

    (manager as any).getCachedFullChat = () => Promise.reject(new TypeError(OLD));
    rootScope.dispatchEvent('chat_full_update', CHAT_ID);
    await settle();

    expect(mocks.logError.mock.calls).toEqual([[expect.any(String), 'TypeError']]);
  });
});

describe('Invite Links that cannot read the chat again', () => {
  it('logs the failure', async() => {
    const {manager} = createServer(OLD);
    await open(ChatInviteLinks, manager);
    await settle();

    mocks.tab.managers.appChatsManager.getChat = () => Promise.reject(new TypeError(OLD));
    rootScope.dispatchEvent('chat_full_update', CHAT_ID);
    await settle();

    expect(mocks.logError.mock.calls).toEqual([[expect.any(String), 'TypeError']]);
  });
});

describe.each([
  ['Channel Type', ChatType],
  ['Invite Links', ChatInviteLinks]
])('%s when the export answers late', (_name, component) => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the link once the server has made it', async() => {
    vi.useFakeTimers();
    const {server, manager, fullChat} = createServer();
    let answer: VoidFunction;
    server.create = () => new Promise<void>((resolve) => answer = resolve);

    const screen = await open(component, manager);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
    // * nothing the cache holds is taken for an answer of the server
    fullChat.exported_invite = {_: 'chatInviteExported', link: OLDER, pFlags: {}};
    rootScope.dispatchEvent('chat_full_update', CHAT_ID);
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.link()).toBeUndefined();

    answer();
    await vi.advanceTimersByTimeAsync(0);

    expect(screen.link()).toBe(shown(component, NEW));
    expect(screen.canRevoke()).toBe(true);
    expect(exports(server.calls)).toBe(1);
  });
});

describe('both invite link screens', () => {
  it('create one link when opened at once', async() => {
    const {server, manager} = createServer();

    const [first, second] = await Promise.all([open(ChatType, manager), open(ChatInviteLinks, manager)]);
    await settle();

    expect(first.link()).toBe(NEW);
    expect(second.link()).toBe(shown(ChatInviteLinks, NEW));
    expect(exports(server.calls)).toBe(1);
  });

  it('create no second link when opened again', async() => {
    const {server, manager} = createServer();

    await open(ChatType, manager);
    await settle();
    await open(ChatInviteLinks, manager);
    await settle();

    expect(exports(server.calls)).toBe(1);
  });

  it.each([
    ['Channel Type', ChatType, ChatInviteLinks],
    ['Invite Links', ChatInviteLinks, ChatType]
  ])('both say that a link brought up from %s still works', async(_name, from, other) => {
    const {server, manager} = createServer(OLD);
    server.revoke = () => { server.link = OLDER; };
    const initiating = await open(from, manager);
    await settle();
    const watching = await open(other, manager);
    await settle();

    initiating.revoke();
    await settle();

    expect(watching.link()).toBe(shown(other, OLDER));
    expect(initiating.caption()).toContain(STILL_WORKS);
    expect(watching.caption()).toContain(STILL_WORKS);

    server.revoke = undefined;
    initiating.revoke();
    await settle();

    expect(watching.link()).toBe(shown(other, NEW));
    expect(initiating.caption()).not.toContain(STILL_WORKS);
    expect(watching.caption()).not.toContain(STILL_WORKS);
  });

  it('both keep the link when the answer to its revocation cannot be read', async() => {
    const {server, manager} = createServer(OLD);
    const channelType = await open(ChatType, manager);
    await settle();
    const inviteLinks = await open(ChatInviteLinks, manager);
    await settle();
    server.revoke = () => { server.link = 'https://web.teagram.io/#~!'; };

    channelType.revoke();
    await settle();

    expect(channelType.link()).toBe(OLD);
    expect(inviteLinks.link()).toBe(shown(ChatInviteLinks, OLD));
  });

  it('show the new link after the other one revoked theirs', async() => {
    const {manager} = createServer(OLD);
    const channelType = await open(ChatType, manager);
    await settle();
    const inviteLinks = await open(ChatInviteLinks, manager);
    await settle();

    channelType.revoke();
    await settle();

    expect(inviteLinks.link()).toBe(shown(ChatInviteLinks, NEW));
  });
});

describe('the screens of a supergroup', () => {
  beforeEach(() => {
    mocks.chat = {_: 'channel', id: CHAT_ID, pFlags: {creator: true, megagroup: true}};
  });

  it('speak of a group on Channel Type', async() => {
    const {manager} = createServer(OLD);
    const screen = await open(ChatType, manager);
    await settle();

    expect(screen.title()).toBe('GroupType');
    expect(screen.element.textContent).toContain('MegaPrivateInfo');
    expect(screen.element.textContent).toContain('MegaPrivateLinkHelp');
    expect(screen.element.textContent).toContain('Channel.UsernameAboutGroup');
    expect(screen.element.textContent).not.toMatch(/ChannelPrivate|ChannelPublic|AboutChannel|InfoChannel/);
  });

  it('speak of a group on Invite Links', async() => {
    const {manager} = createServer(OLD);
    const screen = await open(ChatInviteLinks, manager);
    await settle();

    expect(screen.element.textContent).toContain('Teagram.GroupLinkInfo');
    expect(screen.element.textContent).not.toContain('ChannelLinkInfo');
  });
});

describe('a chat cached as private that the server has made public', () => {
  it.each([
    ['Channel Type', ChatType],
    ['Invite Links', ChatInviteLinks]
  ])('gets no link from %s by being opened', async(_name, component) => {
    const {server, manager} = createServer();
    mocks.serverUsernames = [{_: 'username', username: 'links_test', pFlags: {active: true, editable: true}}];

    const screen = await open(component, manager);
    await settle();

    expect(exports(server.calls)).toBe(0);
    // * Invite Links shows the public link the answer brought
    expect(screen.link()).toBe(component === ChatInviteLinks ? 'web.teagram.io/#~username' : undefined);
  });

  it('has its public link, not its invite link, shown on Invite Links', async() => {
    const {manager} = createServer(OLD);
    mocks.serverUsernames = [{_: 'username', username: 'links_test', pFlags: {active: true, editable: true}}];

    const screen = await open(ChatInviteLinks, manager);
    await settle();

    expect(screen.link()).toBe('web.teagram.io/#~username');
    expect(screen.canRevoke()).toBe(false);
  });

  const privacy = (screen: Screen) => screen.element.querySelector('[aria-pressed="true"]').getAttribute('data-value');
  const canSave = () => mocks.tab.content.querySelector('button').classList.contains('is-visible');
  const pick = async(screen: Screen, value: string) => {
    screen.element.querySelector<HTMLButtonElement>(`[data-value="${value}"]`).click();
    await settle();
  };

  it('reads as public on Channel Type, with its username, and can be saved as private', async() => {
    const {manager} = createServer();
    mocks.serverUsernames = [{_: 'username', username: 'links_test', pFlags: {active: true, editable: true}}];

    const screen = await open(ChatType, manager);
    await settle();

    expect(privacy(screen)).toBe('public');
    expect(mocks.usernameField.getValue()).toBe('links_test');
    expect(canSave()).toBe(false);

    await pick(screen, 'private');

    expect(canSave()).toBe(true);
  });

  it('keeps what its admin has picked and typed on Channel Type meanwhile', async() => {
    const {server, manager} = createServer();
    let answer: VoidFunction;
    server.read = () => new Promise<void>((resolve) => answer = resolve);
    mocks.serverUsernames = [{_: 'username', username: 'links_test', pFlags: {active: true, editable: true}}];

    const screen = await open(ChatType, manager);
    await settle();
    await pick(screen, 'public');
    mocks.usernameField.value = 'typed';
    await pick(screen, 'private');
    server.read = undefined;
    answer();
    await settle();

    expect(privacy(screen)).toBe('private');
    expect(mocks.usernameField.getValue()).toBe('typed');
    expect(mocks.usernameField.originalValue).toBe('links_test');
    expect(canSave()).toBe(true);
  });

  it('gets a new one for its revoked link once its admin has picked Private on Channel Type', async() => {
    const {server, manager} = createServer(OLD);
    mocks.serverUsernames = [{_: 'username', username: 'links_test', pFlags: {active: true, editable: true}}];
    const screen = await open(ChatType, manager);
    await settle();
    expect(privacy(screen)).toBe('public');

    await pick(screen, 'private');
    screen.revoke();
    await settle();

    expect(server.revoked).toEqual([OLD]);
    expect(screen.link()).toBe(NEW);
    expect(exports(server.calls)).toBe(1);
  });

  it('gets one once its admin picks Private', async() => {
    const {server, manager} = createServer();
    mocks.serverUsernames = [{_: 'username', username: 'links_test', pFlags: {active: true, editable: true}}];
    const screen = await open(ChatType, manager);
    await settle();

    screen.element.querySelector<HTMLButtonElement>('[data-value="public"]').click();
    screen.element.querySelector<HTMLButtonElement>('[data-value="private"]').click();
    await settle();

    expect(screen.link()).toBe(NEW);
    expect(exports(server.calls)).toBe(1);
  });
});

describe('a public channel', () => {
  beforeEach(() => {
    mocks.chat.usernames = [{_: 'username', username: 'links_test', pFlags: {active: true, editable: true}}];
  });

  it('gets a link only once Private is selected', async() => {
    const {server, manager} = createServer();
    const screen = await open(ChatType, manager);
    await settle();

    expect(server.calls).toEqual([]);

    screen.element.querySelector<HTMLButtonElement>('[data-value="private"]').click();
    await settle();

    expect(screen.link()).toBe(NEW);
  });

  it('shows no empty link on Invite Links when its username link cannot be built', async() => {
    mocks.publicLink.mockImplementation(async(_getLink: unknown, onError?: () => void): Promise<string> => {
      onError?.();
      return undefined;
    });
    const {manager} = createServer();
    const screen = await open(ChatInviteLinks, manager);
    await settle();

    expect(screen.element.querySelector('.invite-link-container')).toBeNull();
    expect(mocks.toastNew).toHaveBeenCalledWith({langPackKey: 'Error.AnError'});
  });

  it('shows its live invite link on Invite Links once it is read as private', async() => {
    const {server, manager} = createServer(OLD);
    const screen = await open(ChatInviteLinks, manager);
    await settle();
    expect(server.calls).toEqual([]);

    mocks.chat.usernames = undefined;
    rootScope.dispatchEvent('chat_full_update', CHAT_ID);
    await settle();

    expect(screen.link()).toBe(shown(ChatInviteLinks, OLD));
    expect(screen.canRevoke()).toBe(true);
    expect(exports(server.calls)).toBe(0);
  });

  it('is followed on Invite Links through a rename', async() => {
    mocks.publicLink.mockImplementation(async(getLink: () => {username: string}) => `https://web.teagram.io/#~${getLink().username}`);
    const {manager} = createServer();
    const screen = await open(ChatInviteLinks, manager);
    await settle();

    mocks.chat.usernames = [{_: 'username', username: 'renamed', pFlags: {active: true, editable: true}}];
    rootScope.dispatchEvent('chat_update', CHAT_ID);
    await settle();

    expect(screen.link()).toBe('web.teagram.io/#~renamed');
    mocks.menus[0].find((button: any) => button.text === 'CopyLink').onClick();
    mocks.menus[0].find((button: any) => button.text === 'ShareLink').onClick();
    expect(mocks.copy.mock.calls).toEqual([['https://web.teagram.io/#~renamed']]);
    expect(mocks.share.mock.calls).toEqual([[{url: 'https://web.teagram.io/#~renamed', openAfter: true}]]);
  });

  it('keeps to the invite link on Invite Links when the username link is built after it', async() => {
    let build: (url: string) => void;
    mocks.publicLink.mockImplementation(() => new Promise<string>((resolve) => build = resolve));
    const {server, manager} = createServer(OLD);
    const screen = await open(ChatInviteLinks, manager);
    await settle();
    mocks.chat.usernames = undefined;
    rootScope.dispatchEvent('chat_full_update', CHAT_ID);
    await settle();

    build('https://web.teagram.io/#~username');
    await settle();

    expect(screen.link()).toBe(shown(ChatInviteLinks, OLD));
    const menu = (text: string) => mocks.menus[0].find((button: any) => button.text === text);
    menu('CopyLink').onClick();
    menu('ShareLink').onClick();
    screen.revoke();
    await settle();

    expect(mocks.copy.mock.calls).toEqual([[OLD]]);
    expect(mocks.share.mock.calls).toEqual([[{url: OLD, openAfter: true}]]);
    expect(server.revoked).toEqual([OLD]);
  });

  it('is not said on Invite Links to have a link that can be revoked', async() => {
    mocks.chat.usernames = undefined;
    const {server, manager} = createServer(OLD);
    server.revoke = () => server.link = OLDER;
    const screen = await open(ChatInviteLinks, manager);
    await settle();
    screen.revoke();
    await settle();
    expect(screen.caption()).toContain(STILL_WORKS);

    mocks.chat.usernames = [{_: 'username', username: 'links_test', pFlags: {active: true, editable: true}}];
    rootScope.dispatchEvent('chat_full_update', CHAT_ID);
    await settle();

    expect(screen.link()).toBe('web.teagram.io/#~username');
    expect(screen.canRevoke()).toBe(false);
    expect(screen.caption()).not.toContain(STILL_WORKS);
  });

  it('revokes nothing from a menu opened on Invite Links before the channel turned public', async() => {
    mocks.chat.usernames = undefined;
    const {server, manager} = createServer(OLD);
    const screen = await open(ChatInviteLinks, manager);
    await settle();
    // * what an open menu holds: its items were verified when it opened
    expect(screen.canRevoke()).toBe(true);

    mocks.chat.usernames = [{_: 'username', username: 'links_test', pFlags: {active: true, editable: true}}];
    rootScope.dispatchEvent('chat_update', CHAT_ID);
    await settle();
    expect(screen.link()).toBe('web.teagram.io/#~username');
    screen.revoke();
    await settle();

    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(server.revoked).toEqual([]);
  });

  it('shows its username on Invite Links, with nothing to revoke', async() => {
    const {server, manager} = createServer();
    const screen = await open(ChatInviteLinks, manager);
    await settle();

    expect(screen.link()).toBe('web.teagram.io/#~username');
    expect(screen.canRevoke()).toBe(false);
    expect(server.calls).toEqual([]);
  });
});
