import {Component, createEffect, createRoot, createSignal, JSX, onMount, Show} from 'solid-js';
import {createStore, SetStoreFunction} from 'solid-js/store';
import {AccountPassword, InputPrivacyKey, Passkey, WebAuthorization} from '@layer';
import rootScope from '@lib/rootScope';
import {i18n, LangPackKey} from '@lib/langPack';
import CheckboxFieldTsx from '@components/checkboxFieldTsx';
import Section from '@components/section';
import convertKeyToInputKey from '@helpers/string/convertKeyToInputKey';
import getPrivacyRulesDetails from '@appManagers/utils/privacy/getPrivacyRulesDetails';
import PrivacyType from '@appManagers/utils/privacy/privacyType';
import {toastNew} from '@components/toast';
import {joinDeepPath} from '@helpers/object/setDeepProperty';
import createAgeVerification from '@components/popups/ageVerification';
import {clearSensitiveSpoilers} from '@components/wrappers/mediaSpoiler';
import useContentSettings from '@stores/contentSettings';
import {openChangeLoginEmailTab} from '@components/sidebarLeft/tabs/changeLoginEmail';
import {wrapEmailPattern} from '@components/emailVerification';
import IS_WEB_AUTHN_SUPPORTED from '@environment/webAuthn';
import showPasskeyPopup from '@components/popups/passkey';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import {usePromiseCollector} from '@components/solidJsTabs/promiseCollector';
import type {AppPrivacyAndSecurityTab} from '@components/solidJsTabs/tabs';
import Row from '@components/rowTsx';
import {renderComponent} from '@helpers/solid/renderComponent';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

const PrivacyAndSecurity: Component = () => {
  const [tab] = useSuperTab<typeof AppPrivacyAndSecurityTab>();
  const promiseCollector = usePromiseCollector();
  const p = tab.payload;

  const contentSettings = useContentSettings();

  let sessionsContent!: HTMLElement;
  let privacyContent!: HTMLElement;
  let newChatsContent!: HTMLElement;
  let sensitiveContent!: HTMLElement;

  const [newChatsHidden, setNewChatsHidden] = createSignal(false);
  const [sensitiveHidden, setSensitiveHidden] = createSignal(true);

  onMount(() => {
    tab.container.classList.add('dont-u-dare-block-me');

    const build = async() => {
      const SUBTITLE: LangPackKey = 'Loading';
      const promises: Promise<any>[] = [];

      {
        let blockedPeerIds: PeerId[];
        let passwordState: AccountPassword;
        let websites: WebAuthorization[];
        let passkeys: Passkey[];
        let setPasskeys: SetStoreFunction<Passkey[]>;

        const [blockedSubtitle, setBlockedSubtitle] = createSignal<JSX.Element>(i18n(SUBTITLE));
        const [blockedFrozen, setBlockedFrozen] = createSignal(true);
        const [websitesSubtitle, setWebsitesSubtitle] = createSignal<JSX.Element>(i18n(SUBTITLE));
        const [websitesFrozen, setWebsitesFrozen] = createSignal(true);
        const [websitesHidden, setWebsitesHidden] = createSignal(false);
        const [passcodeSubtitle, setPasscodeSubtitle] = createSignal<JSX.Element>(i18n(SUBTITLE));
        const [passcodeFrozen, setPasscodeFrozen] = createSignal(true);
        const [twoFactorSubtitle, setTwoFactorSubtitle] = createSignal<JSX.Element>(i18n(SUBTITLE));
        const [twoFactorFrozen, setTwoFactorFrozen] = createSignal(true);
        const [emailSubtitle, setEmailSubtitle] = createSignal<JSX.Element>(i18n(SUBTITLE));
        const [emailFrozen, setEmailFrozen] = createSignal(true);
        const [emailHidden, setEmailHidden] = createSignal(true);
        const [passkeysSubtitle, setPasskeysSubtitle] = createSignal<JSX.Element>(i18n(SUBTITLE));
        const [passkeysFrozen, setPasskeysFrozen] = createSignal(true);
        const [passkeysHidden, setPasskeysHidden] = createSignal(false);

        const openPasskeysTab = () => {
          tab.slider.createTab(hotReloadGuard.tabs.AppPasskeysTab).open({
            passkeys,
            setPasskeys
          });
        };

        const updateActiveWebsites = (promise = tab.managers.appSeamlessLoginManager.getWebAuthorizations()) => {
          return promise.then((authorizations) => {
            websites = authorizations;
            setWebsitesSubtitle(i18n('Privacy.Websites', [websites.length]));
            setWebsitesHidden(!websites.length);
            setWebsitesFrozen(false);
          });
        };

        const updatePasskeys = () => {
          setPasskeysFrozen(true);
          return Promise.all([
            tab.managers.apiManager.getAppConfig(),
            tab.managers.appAccountManager.getPasskeys()
          ]).then(([appConfig, passkeysResult]) => {
            setPasskeysFrozen(false);
            [passkeys, setPasskeys] = createStore(passkeysResult.passkeys);

            createRoot((dispose) => {
              tab.middlewareHelper.onDestroy(dispose);
              createEffect(() => {
                setPasskeysSubtitle(i18n('Passkeys', [passkeys.length]));
                setPasskeysHidden(
                  !passkeys.length && (!appConfig.settings_display_passkeys || !IS_WEB_AUTHN_SUPPORTED)
                );
              });
            });
          });
        };

        renderComponent({
          element: sessionsContent,
          Component: () => (
            <>
              <Row clickable={() => {
                if(!blockedFrozen()) tab.slider.createTab(hotReloadGuard.tabs.AppBlockedUsersTab).open({peerIds: blockedPeerIds});
              }}>
                <Row.Icon icon="person_crossed_filled" />
                <Row.Title>{i18n('BlockedUsers')}</Row.Title>
                <Row.Subtitle>{blockedSubtitle()}</Row.Subtitle>
              </Row>
              <Row
                classList={{hide: websitesHidden()}}
                clickable={() => {
                  if(websitesFrozen()) return;
                  const webTab = tab.slider.createTab(hotReloadGuard.tabs.AppActiveWebSessionsTab);
                  webTab.eventListener.addEventListener('destroy', () => {
                    updateActiveWebsites();
                  });
                  webTab.open(websites);
                }}
              >
                <Row.Icon icon="mention_filled" />
                <Row.Title>{i18n('OtherWebSessions')}</Row.Title>
                <Row.Subtitle>{websitesSubtitle()}</Row.Subtitle>
              </Row>
              <Row clickable={() => !passcodeFrozen() && hotReloadGuard.tabs.AppPasscodeLockTab.openChecked(tab.slider)}>
                <Row.Icon icon="key_filled" />
                <Row.Title>{i18n('PasscodeLock.Item.Title')}</Row.Title>
                <Row.Subtitle>{passcodeSubtitle()}</Row.Subtitle>
              </Row>
              <Row clickable={() => !twoFactorFrozen() && hotReloadGuard.tabs.AppTwoStepVerificationTab.openChecked(tab.slider, passwordState)}>
                <Row.Icon icon="two_factor_auth_filled" />
                <Row.Title>{i18n('TwoStepVerification')}</Row.Title>
                <Row.Subtitle>{twoFactorSubtitle()}</Row.Subtitle>
              </Row>
              <Show when={!emailHidden()}>
                <Row clickable={() => {
                  if(emailFrozen()) return;
                  openChangeLoginEmailTab(tab.slider, passwordState);
                }}>
                  <Row.Icon icon="email_filled" />
                  <Row.Title>{i18n('LoginEmail')}</Row.Title>
                  <Row.Subtitle>{emailSubtitle()}</Row.Subtitle>
                </Row>
              </Show>
              <Row
                classList={{hide: passkeysHidden()}}
                clickable={() => {
                  if(passkeysFrozen()) return;
                  if(passkeys.length) {
                    openPasskeysTab();
                    return;
                  }

                  showPasskeyPopup((passkey) => {
                    setPasskeys([passkey]);
                    openPasskeysTab();
                  });
                }}
              >
                <Row.Icon icon="faceid_filled" />
                <Row.Title>{i18n('Privacy.Passkeys')}</Row.Title>
                <Row.Subtitle>{passkeysSubtitle()}</Row.Subtitle>
              </Row>
            </>
          ),
          middleware: tab.middlewareHelper.get()
        });

        const setBlockedCount = (count: number) => {
          setBlockedSubtitle(i18n(
            count ? 'PrivacySettingsController.UserCount' : 'BlockedEmpty',
            [count]
          ));
        };

        tab.listenerSetter.add(rootScope)('peer_block', () => {
          /* const {blocked, peerId} = update;
          if(!blocked) blockedPeerIds.findAndSplice((p) => p === peerId);
          else blockedPeerIds.unshift(peerId);
          blockedCount += blocked ? 1 : -1;
          setBlockedCount(blockedCount); */
          updateBlocked();
        });

        const updateBlocked = () => {
          tab.managers.appUsersManager.getBlocked().then((res) => {
            setBlockedCount(res.count);
            blockedPeerIds = res.peerIds;
            setBlockedFrozen(false);
          });
        };

        updateBlocked();

        tab.managers.passwordManager.getState().then((state) => {
          passwordState = state;
          setTwoFactorSubtitle(i18n(state.pFlags.has_password ? 'PrivacyAndSecurity.Item.On' : 'PrivacyAndSecurity.Item.Off'));
          setTwoFactorFrozen(false);

          if(state.login_email_pattern) {
            setEmailSubtitle(wrapEmailPattern(state.login_email_pattern));
            setEmailFrozen(false);
            setEmailHidden(false);
          }

          // console.log('password state', state);
        });

        const setPasscodeEnabledState = (enabled?: boolean) => {
          setPasscodeSubtitle(i18n(enabled ? 'PrivacyAndSecurity.Item.On' : 'PrivacyAndSecurity.Item.Off'));
        };
        tab.managers.appStateManager.getState().then((state) => {
          setPasscodeEnabledState(state.settings?.passcode?.enabled || false);
          setPasscodeFrozen(false);
        });
        tab.listenerSetter.add(rootScope)('settings_updated', ({key, value}) => {
          if(key === joinDeepPath('settings', 'passcode', 'enabled'))
            setPasscodeEnabledState(value);
        });

        promises.push(updateActiveWebsites(p.webAuthorizations));
        updatePasskeys();
      }

      {
        const [lastSeenSubtitle, setLastSeenSubtitle] = createSignal<JSX.Element>(i18n(SUBTITLE));
        const key: InputPrivacyKey['_'] = 'inputPrivacyKeyStatusTimestamp';

        renderComponent({
          element: privacyContent,
          Component: () => (
            <Row clickable={() => tab.slider.createTab(hotReloadGuard.tabs.AppPrivacyLastSeenTab).open()}>
              <Row.Title>{i18n('LastSeenTitle')}</Row.Title>
              <Row.Subtitle>{lastSeenSubtitle()}</Row.Subtitle>
            </Row>
          ),
          middleware: tab.middlewareHelper.get()
        });

        const updateLastSeenRow = () => {
          const map: {[key in PrivacyType]: LangPackKey} = {
            [PrivacyType.Everybody]: 'PrivacySettingsController.Everbody',
            [PrivacyType.Contacts]: 'PrivacySettingsController.MyContacts',
            [PrivacyType.Nobody]: 'PrivacySettingsController.Nobody'
          };

          tab.managers.appPrivacyManager.getPrivacy(key).then((rules) => {
            const details = getPrivacyRulesDetails(rules);
            const disallowLength = details.disallowPeers.users.length + details.disallowPeers.chats.length;
            const allowLength = details.allowPeers.users.length + details.allowPeers.chats.length;

            const subtitle: JSX.Element[] = [i18n(map[details.type])];
            if(disallowLength || allowLength) {
              // * signed counts read left to right in any language, "(-2, +3)", not "(2-, 3+)"
              const counts = `(${[-disallowLength, allowLength ? '+' + allowLength : 0].filter(Boolean).join(', ')})`;
              subtitle.push(' ', <span dir="ltr">{counts}</span>);
            }
            setLastSeenSubtitle(subtitle);
          });
        };

        updateLastSeenRow();

        tab.listenerSetter.add(rootScope)('privacy_update', (update) => {
          if(convertKeyToInputKey(update.key._) === key) {
            updateLastSeenRow();
          }
        });
      }

      {
        const archiveAndMuteSignal = createSignal(false);
        renderComponent({
          element: newChatsContent,
          Component: () => (
            <Row>
              <Row.CheckboxFieldToggle>
                <CheckboxFieldTsx signal={archiveAndMuteSignal} toggle />
              </Row.CheckboxFieldToggle>
              <Row.Title>{i18n('ArchiveAndMute')}</Row.Title>
            </Row>
          ),
          middleware: tab.middlewareHelper.get()
        });

        let enabled: boolean, destroyed: boolean;
        tab.eventListener.addEventListener('destroy', async() => {
          destroyed = true;
          if(enabled === undefined || enabled === archiveAndMuteSignal[0]()) return;
          return tab.managers.appPrivacyManager.setGlobalPrivacySettings({
            _: 'globalPrivacySettings',
            pFlags: {
              ...(await p.globalPrivacy).pFlags,
              archive_and_mute_new_noncontact_peers: archiveAndMuteSignal[0]() || undefined
            }
          });
        }, {once: true});

        const promise = Promise.all([
          p.appConfig,
          p.globalPrivacy
        ]).then(([appConfig, settings]) => {
          if(destroyed) {
            return;
          }

          const onPremiumToggle = (isPremium: boolean) => {
            setNewChatsHidden(!isPremium && !appConfig.autoarchive_setting_available);
          };

          tab.listenerSetter.add(rootScope)('premium_toggle', onPremiumToggle);
          onPremiumToggle(rootScope.premium);

          enabled = !!settings.pFlags.archive_and_mute_new_noncontact_peers;
          archiveAndMuteSignal[1](enabled);
        });

        promises.push(promise);
      }

      {
        const sensitiveSignal = createSignal(false);
        let pendingChange = false;
        const onSensitiveChange = (newEnabled: boolean) => {
          if(pendingChange) {
            sensitiveSignal[1](!newEnabled);
            return;
          }

          if(newEnabled && contentSettings.needAgeVerification()) {
            sensitiveSignal[1](false);
            createAgeVerification().then((verified) => {
              if(verified) {
                sensitiveSignal[1](true);
                clearSensitiveSpoilers();
              }
            })
            return;
          }

          pendingChange = true;

          tab.managers.appPrivacyManager.setContentSettings({
            sensitive_enabled: newEnabled
          }).then(() => {
            if(newEnabled) {
              clearSensitiveSpoilers();
            }
          }, () => {
            toastNew({langPackKey: 'Error.AnError'});
            sensitiveSignal[1](!newEnabled);
          }).finally(() => {
            pendingChange = false;
          });
        };

        renderComponent({
          element: sensitiveContent,
          Component: () => (
            <Row>
              <Row.CheckboxFieldToggle>
                <CheckboxFieldTsx signal={sensitiveSignal} toggle onChange={onSensitiveChange} />
              </Row.CheckboxFieldToggle>
              <Row.Title>{i18n('PrivacyAndSecurity.SensitiveText')}</Row.Title>
            </Row>
          ),
          middleware: tab.middlewareHelper.get()
        });

        if(contentSettings.sensitiveCanChange()) {
          sensitiveSignal[1](contentSettings.sensitiveEnabled());
          setSensitiveHidden(false);
        }
      }

      await Promise.all(promises);
    };

    promiseCollector.collect(build());
  });

  return (
    <>
      <Section
        caption="SessionsInfo"
        noDelimiter
        contentProps={{ref: (el) => sessionsContent = el}}
      />
      <Section
        name="PrivacyTitle"
        contentProps={{ref: (el) => privacyContent = el, class: 'privacy-navigation-container'}}
      />
      <Section
        name="NewChatsFromNonContacts"
        caption="ArchiveAndMuteInfo"
        classList={{hide: newChatsHidden()}}
        contentProps={{ref: (el) => newChatsContent = el}}
      />
      <Section
        name="Privacy.SensitiveContent"
        caption="PrivacyAndSecurity.SensitiveDesc"
        classList={{hide: sensitiveHidden()}}
        contentProps={{ref: (el) => sensitiveContent = el}}
      />
    </>
  );
};

export default PrivacyAndSecurity;
