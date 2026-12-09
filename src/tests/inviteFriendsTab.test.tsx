import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {JSX} from 'solid-js';
import {createStore} from 'solid-js/store';
import {render} from 'solid-js/web';
import InviteFriends from '@components/sidebarLeft/tabs/inviteFriends';

const mocks = vi.hoisted(() => ({
  tab: undefined as any,
  appConfig: undefined as any,
  setAppConfig: undefined as any,
  now: 1_000,
  listUserInvites: vi.fn(),
  createUserInvite: vi.fn(),
  createPopup: vi.fn()
}));

vi.mock('@helpers/date', () => ({formatDate: vi.fn(() => ({textContent: ''}))}));
vi.mock('@helpers/dom/customProperties', () => ({
  default: {getProperty: vi.fn((name: string) => name === 'green-color' ? '#55a76a' : '#e05b53')}
}));
vi.mock('@helpers/clipboard', () => ({copyTextToClipboard: vi.fn()}));
vi.mock('@helpers/solid/createListenerSetter', () => ({default: vi.fn()}));
vi.mock('@components/wrappers/wrapDuration', () => ({wrapLeftDuration: vi.fn()}));
vi.mock('@components/call/callLogo', () => ({default: () => <span />}));
vi.mock('@components/confirmationPopup', () => ({default: vi.fn()}));
vi.mock('@components/toast', () => ({toastNew: vi.fn()}));
vi.mock('@components/sidebarLeft/tabs/inviteLink', () => ({
  InviteLink: class InviteLink {
    container = document.createElement('div');
    copyLink = (): void => undefined;
    constructor(_options: any) {}
  }
}));
vi.mock('@components/popups/indexTsx', () => {
  const PopupElement: any = (props: {children?: JSX.Element}) => <div>{props.children}</div>;
  PopupElement.POPUPS = [];
  PopupElement.Header = (props: {children?: JSX.Element}) => <div>{props.children}</div>;
  PopupElement.Body = (props: {children?: JSX.Element}) => <div>{props.children}</div>;
  PopupElement.CloseButton = () => <button />;
  return {
    default: PopupElement,
    createPopup: mocks.createPopup,
    usePopupContext: vi.fn()
  };
});
vi.mock('@components/mediaHeader', () => {
  const MediaHeader: any = (props: {children?: JSX.Element}) => <div>{props.children}</div>;
  MediaHeader.Title = (props: {children?: JSX.Element}) => <div>{props.children}</div>;
  MediaHeader.Subtitle = (props: {children?: JSX.Element}) => <div>{props.children}</div>;
  return {default: MediaHeader};
});
vi.mock('@components/buttonTsx', () => ({
  default: (props: {text: string, disabled?: boolean, class?: string, onClick?: () => void, ref?: (element: HTMLElement) => void}) => {
    const element = (
      <button class={props.class} disabled={props.disabled} onClick={props.onClick}>{props.text}</button>
    ) as HTMLButtonElement;
    props.ref?.(element);
    return element;
  }
}));
vi.mock('@components/section', () => ({
  default: (props: {children?: JSX.Element, caption?: JSX.Element}) => <section>{props.caption}{props.children}</section>
}));
vi.mock('@components/putPreloader', () => ({PreloaderTsx: () => <span />}));
vi.mock('@components/usernameRow', () => ({
  default: (props: {
    title?: JSX.Element,
    subtitle?: JSX.Element | JSX.Element[],
    mediaRef?: (element: HTMLDivElement) => void
  }) => <div ref={props.mediaRef}>{props.title}{props.subtitle}</div>
}));
vi.mock('@lib/langPack', () => ({i18n: vi.fn((key: string) => document.createTextNode(key))}));
vi.mock('@lib/rootScope', () => ({
  default: {
    managers: {
      appAccountManager: {
        listUserInvites: mocks.listUserInvites,
        createUserInvite: mocks.createUserInvite
      }
    }
  }
}));
vi.mock('@helpers/tsNow', () => ({default: () => mocks.now}));
vi.mock('@stores/appState', () => ({useAppConfig: () => mocks.appConfig}));
vi.mock('@components/solidJsTabs/superTabProvider', () => ({useSuperTab: () => [mocks.tab]}));
// * the logger's imports read the server context too: only the host is pinned, the rest is the real module
vi.mock('@config/serverContext', async(importOriginal) => ({...(await importOriginal<object>()), getActiveServerHost: () => 'web.teagram.io'}));

function deferred<T>() {
  let resolve: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => resolve = resolvePromise);
  return {promise, resolve: (value: T) => resolve(value)};
}

let dispose: () => void;

function mount() {
  const container = document.createElement('div');
  document.body.append(container);
  mocks.tab = {close: vi.fn(() => queueMicrotask(() => dispose()))};
  dispose = render(() => <InviteFriends />, container);
  return container;
}

beforeEach(() => {
  mocks.now = 1_000;
  [mocks.appConfig, mocks.setAppConfig] = createStore({user_invites_enabled: true, registration_mode: 'invite'});
  mocks.listUserInvites.mockResolvedValue({invites: [], quota: 1, weekly_count: 0});
  mocks.createUserInvite.mockReset();
  mocks.createPopup.mockReset();
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.clearAllMocks();
});

describe('Invite friends tab', () => {
  it('keeps the W15 invites-off screen open and shows existing invites', async() => {
    [mocks.appConfig, mocks.setAppConfig] = createStore({user_invites_enabled: false, registration_mode: 'invite'});
    mocks.listUserInvites.mockResolvedValue({
      invites: [{_: 'teagram.userInvite', id: 7, state: 'pending', created_at: 900, expires_at: 2_000}],
      quota: 1,
      weekly_count: 0
    });
    const container = mount();

    await vi.waitFor(() => expect(mocks.listUserInvites).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(container.textContent).toContain('Teagram.Invite.Pending'));

    expect(container.textContent).toContain('Teagram.Invite.Off');
    expect(container.querySelector('button').disabled).toBe(true);
    expect(container.textContent).not.toContain('Teagram.Invite.Left');
    const ring = container.querySelector('.usernames-username-icon-circle') as SVGCircleElement;
    expect(ring.style.strokeDasharray).not.toBe('');
    expect(ring.style.getPropertyValue('--color')).not.toBe('');
    expect(mocks.tab.close).not.toHaveBeenCalled();
  });

  it('shows the loading status from the moment the screen mounts while the invite list is pending', async() => {
    mocks.listUserInvites.mockReturnValue(new Promise(() => {}));
    const container = mount();

    // * the e2e spec waits for this status right after the row opens the screen
    await vi.waitFor(() => expect(container.querySelector('[role="status"][aria-label="Teagram.Invite.Loading"]')).not.toBeNull());
    expect(mocks.listUserInvites).toHaveBeenCalledOnce();
  });

  it('shows the type of the rejection that failed the list on the failed state', async() => {
    mocks.listUserInvites.mockRejectedValue({type: 'MIDDLEWARE'});
    const container = mount();

    await vi.waitFor(() => expect(container.querySelector('[data-list-error="MIDDLEWARE"]')).not.toBeNull());
  });

  it('does not draw pending expiry rings when registration is closed', async() => {
    [mocks.appConfig, mocks.setAppConfig] = createStore({user_invites_enabled: true, registration_mode: 'closed'});
    mocks.listUserInvites.mockResolvedValue({
      invites: [{_: 'teagram.userInvite', id: 7, state: 'pending', created_at: 900, expires_at: 2_000}],
      quota: 1,
      weekly_count: 0
    });
    const container = mount();

    await vi.waitFor(() => expect(container.textContent).toContain('Teagram.Invite.Closed'));

    const ring = container.querySelector('.usernames-username-icon-circle') as SVGCircleElement;
    expect(ring.style.strokeDasharray).toBe('');
    expect(ring.style.getPropertyValue('--color')).toBe('');
  });

  it('keeps the screen open when invites are disabled while it is active', async() => {
    mocks.listUserInvites.mockResolvedValue({
      invites: [{_: 'teagram.userInvite', id: 7, state: 'pending', created_at: 900, expires_at: 2_000}],
      quota: 1,
      weekly_count: 0
    });
    let updateClock: (() => void) | undefined;
    vi.spyOn(window, 'setInterval').mockImplementation((handler: (...args: any[]) => void) => {
      updateClock = handler;
      return 0 as unknown as ReturnType<typeof window.setInterval>;
    });
    const container = mount();
    await vi.waitFor(() => expect(container.textContent).toContain('Teagram.Invite.Pending'));
    const ring = container.querySelector('.usernames-username-icon-circle') as SVGCircleElement;
    const initialRing = ring.style.strokeDasharray;
    const initialColor = ring.style.getPropertyValue('--color');
    expect(initialRing).not.toBe('');
    expect(initialColor).not.toBe('');

    mocks.now = 1_250;
    updateClock?.();
    const enabledColor = ring.style.getPropertyValue('--color');
    const initialHue = Number(initialColor.slice(5, initialColor.indexOf(',')));
    const enabledHue = Number(enabledColor.slice(5, enabledColor.indexOf(',')));
    expect(enabledHue).toBeGreaterThan(initialHue);

    mocks.setAppConfig('user_invites_enabled', false);
    updateClock?.();

    await vi.waitFor(() => expect(container.textContent).toContain('Teagram.Invite.Off'));
    expect(container.textContent).not.toContain('Teagram.Invite.Left');
    expect(ring.style.strokeDasharray).not.toBe(initialRing);
    expect(ring.style.getPropertyValue('--color')).not.toBe(initialColor);
    expect(mocks.tab.close).not.toHaveBeenCalled();
  });

  it('shows the created link when the tab closes during invite creation', async() => {
    const createRequest = deferred<{id: number, link: string, expires_at: number}>();
    mocks.createUserInvite.mockReturnValue(createRequest.promise);
    const container = mount();

    await vi.waitFor(() => expect(container.querySelector('button').disabled).toBe(false));
    container.querySelector('button').click();
    expect(mocks.createUserInvite).toHaveBeenCalledOnce();

    mocks.tab.close();
    createRequest.resolve({id: 7, link: 'https://web.teagram.io/+invite#secret', expires_at: 2_000});

    await vi.waitFor(() => expect(mocks.createPopup).toHaveBeenCalledOnce());
    expect(mocks.listUserInvites).toHaveBeenCalledOnce();
  });
});
