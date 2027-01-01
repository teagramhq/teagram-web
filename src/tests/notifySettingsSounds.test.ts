import {describe, expect, it, vi} from 'vitest';
import {AppNotificationsManager} from '@appManagers/appNotificationsManager';
import type {InputNotifyPeer, InputPeerNotifySettings, NotificationSound, PeerNotifySettings, Update} from '@layer';
import '@helpers/peerIdPolyfill';

const peer: InputNotifyPeer = {_: 'inputNotifyUsers'};
const none: NotificationSound = {_: 'notificationSoundNone'};
const byDefault: NotificationSound = {_: 'notificationSoundDefault'};

async function save(settings: object) {
  const manager = Object.create(AppNotificationsManager.prototype) as AppNotificationsManager;
  const invokeApi = vi.fn(async() => true);
  const generateLocalNotifySettingsUpdate = vi.fn();
  Object.assign(manager as any, {apiManager: {invokeApi}, generateLocalNotifySettingsUpdate});

  await manager.updateNotifySettings(peer, {_: 'inputPeerNotifySettings', ...settings} as InputPeerNotifySettings);

  const sent = (invokeApi.mock.calls[0] as any)[1].settings as InputPeerNotifySettings;
  // * what the tab keeps is what was sent
  expect(generateLocalNotifySettingsUpdate).toHaveBeenCalledExactlyOnceWith(peer, sent);
  return sent;
}

describe('saving notification settings', () => {
  it('keeps the sounds of settings copied from what was read', async() => {
    const sent = await save({show_previews: false, ios_sound: none, other_sound: none, stories_other_sound: byDefault});

    expect(sent.sound).toEqual(none);
    expect(sent.stories_sound).toEqual(byDefault);
    expect(sent.show_previews).toBe(false);
  });

  it('sends the sound a caller chose over the one that was read', async() => {
    const sent = await save({sound: byDefault, other_sound: none});

    expect(sent.sound).toEqual(byDefault);
  });

  it('sends no sound where there is none', async() => {
    const sent = await save({});

    expect(sent.sound).toBeUndefined();
    expect(sent.stories_sound).toBeUndefined();
  });

  it.each([
    ['saved', false],
    ['kept locally only', true]
  ])('clears both sounds a caller drops from settings that are %s', async(_, local) => {
    const manager = Object.create(AppNotificationsManager.prototype) as AppNotificationsManager;
    const invokeApi = vi.fn(async() => true);
    const generateLocalNotifySettingsUpdate = vi.fn();
    Object.assign(manager as any, {
      apiManager: {invokeApi},
      generateLocalNotifySettingsUpdate,
      getNotifySettings: async() => ({_: 'peerNotifySettings', mute_until: 100, other_sound: none, stories_other_sound: none})
    });

    await manager.editNotifySettings(
      {_: 'inputNotifyPeer', peer: {_: 'inputPeerSelf'}},
      {sound: undefined, stories_sound: undefined},
      local
    );

    const kept = generateLocalNotifySettingsUpdate.mock.calls[0][1];
    expect(kept.sound).toBeUndefined();
    expect(kept.stories_sound).toBeUndefined();
    expect(kept).not.toHaveProperty('other_sound');
    expect(kept).not.toHaveProperty('stories_other_sound');
    expect(kept.mute_until).toBe(100);
    expect(invokeApi).toHaveBeenCalledTimes(local ? 0 : 1);
  });

  it('sends the sounds written last when the next save comes before the server answers', async() => {
    const manager = Object.create(AppNotificationsManager.prototype) as AppNotificationsManager;
    const invokeApi = vi.fn(async() => true);
    let kept: PeerNotifySettings = {_: 'peerNotifySettings', other_sound: none, stories_other_sound: none};
    Object.assign(manager as any, {
      apiManager: {invokeApi},
      apiUpdatesManager: {processLocalUpdate: (update: Update.updateNotifySettings) => { kept = update.notify_settings; }},
      getNotifySettings: async() => kept
    });
    const ofSelf = {_: 'inputNotifyPeer', peer: {_: 'inputPeerSelf'}} as const;

    await manager.editNotifySettings(ofSelf, {sound: byDefault, stories_sound: byDefault});
    await manager.editNotifySettings(ofSelf, {mute_until: 5});

    expect((invokeApi.mock.calls[1] as any)[1].settings).toMatchObject({sound: byDefault, stories_sound: byDefault, mute_until: 5});
  });

  it('keeps the read sounds of a copy that is only kept locally', () => {
    const manager = Object.create(AppNotificationsManager.prototype) as AppNotificationsManager;
    const processLocalUpdate = vi.fn();
    Object.assign(manager as any, {apiUpdatesManager: {processLocalUpdate}});

    manager.generateLocalNotifySettingsUpdate(peer, {_: 'inputPeerNotifySettings', other_sound: none} as InputPeerNotifySettings);

    expect(processLocalUpdate.mock.calls[0][0].notify_settings.other_sound).toEqual(none);
  });
});
