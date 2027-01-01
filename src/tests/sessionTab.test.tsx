import {afterEach, describe, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import {JSX} from 'solid-js';
import SessionTab from '@components/sidebarLeft/tabs/session';
import {Authorization} from '@layer';

const mocks = vi.hoisted(() => ({tab: undefined as any}));

vi.mock('@components/solidJsTabs/superTabProvider', () => ({
  useSuperTab: () => [mocks.tab]
}));

vi.mock('@components/mediaHeader', () => {
  const MediaHeader = (props: {children: JSX.Element}) => <div>{props.children}</div>;
  MediaHeader.Sticker = (): JSX.Element => null;
  MediaHeader.Title = (props: {children: JSX.Element}) => <div class="title">{props.children}</div>;
  MediaHeader.Subtitle = (): JSX.Element => null;
  return {default: MediaHeader};
});

vi.mock('@components/section', () => ({
  default: (props: {children: JSX.Element}) => <div>{props.children}</div>
}));

vi.mock('@components/buttonTsx', () => ({
  default: (): JSX.Element => null
}));

vi.mock('@components/sidebarLeft/tabs/sessionInfoRow', () => ({
  default: (props: {value: string}) => <div class="info">{props.value}</div>
}));

let dispose: () => void;

function mount(overrides: Partial<Authorization.authorization>) {
  mocks.tab = {payload: {authorization: {
    _: 'authorization',
    pFlags: {},
    hash: 1,
    date_created: 1,
    date_active: 2,
    ...overrides
  }}};

  const container = document.createElement('div');
  dispose = render(() => <SessionTab />, container);
  return {
    title: container.querySelector('.title').textContent,
    // application, system, location
    info: Array.from(container.querySelectorAll('.info'), (element) => element.textContent)
  };
}

afterEach(() => dispose());

describe('session tab', () => {
  it('names the app, the browser and the system of a web session', () => {
    expect(mount({
      api_id: 1025907,
      app_version: '2.2',
      platform: 'webk',
      system_version: 'MacIntel',
      device_model: 'Chrome on macOS'
    })).toEqual({title: 'Chrome on macOS', info: ['Teagram Web 2.2', 'macOS', '']});
  });

  it('says nothing it was not told', () => {
    expect(mount({app_version: '2.2'})).toEqual({title: 'ChatAutomation.SessionDevice', info: ['', '', '']});
  });
});
