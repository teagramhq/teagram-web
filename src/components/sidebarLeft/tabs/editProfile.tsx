import {createEffect, createResource, createSignal, JSX, onCleanup, onMount, Show} from 'solid-js';
import {useSuperTab} from '@components/solidJsTabs/superTabProvider';
import {usePromiseCollector} from '@components/solidJsTabs/promiseCollector';
import {useHotReloadGuard} from '@lib/solidjs/hotReloadGuard';
import {type AppEditProfileTab} from '@components/solidJsTabs/tabs';
import Section from '@components/section';
import Row from '@components/rowTsx';
import {InputFieldTsx} from '@components/inputFieldTsx';
import {i18n, LangPackKey} from '@lib/langPack';
import rootScope from '@lib/rootScope';
import getPeerEditableUsername from '@appManagers/utils/peers/getPeerEditableUsername';
import EditPeer from '@components/editPeer';
import InputField from '@components/inputField';
import {UsernameInputField} from '@components/usernameInputField';
import UsernamesSection from '@components/usernamesSection';
import wrapPeerTitle from '@components/wrappers/peerTitle';
import wordString from '@components/popups/wordString';
import {toastNew} from '@components/toast';
import {attachClickEvent} from '@helpers/dom/clickEvent';
import {purchaseUsernameCaption} from '@components/sidebarLeft/tabs/purchaseUsernameCaption';
import {BusinessWorkHours, ConnectedBot, User, UserFull} from '@layer';
import OpeningHours from '@helpers/openingHours';
import {trackAvatarUpload} from '@stores/avatarUpload';
import {useAppConfig} from '@stores/appState';
import usePremium from '@stores/premium';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

type AppEditProfileTabType = typeof AppEditProfileTab;

export type EditProfileTabPayload = {
  bioMaxLength: MaybePromise<number>,
  user: MaybePromise<User.user>,
  userFull: MaybePromise<UserFull.userFull>,
  connectedBot: MaybePromise<ConnectedBot.connectedBot | undefined>
};

const getUsernameSaveErrorLangKey = (error: unknown): LangPackKey => {
  const type = (error as {type?: string} | null | undefined)?.type;
  switch(type) {
    case 'USERNAME_IMMUTABLE': return 'EditProfile.Username.Immutable';
    case 'USERNAME_OCCUPIED': return 'EditProfile.Username.Taken';
    case 'USERNAME_INVALID': return 'EditProfile.Username.Invalid';
    default: return 'Error.AnError';
  }
};

const EditProfileTab = () => {
  const [tab] = useSuperTab<AppEditProfileTabType>();
  const promiseCollector = usePromiseCollector();
  const {appSidebarLeft} = useHotReloadGuard();

  const payload = tab.payload;
  const loadPromise = Promise.all([
    Promise.resolve(payload.bioMaxLength),
    Promise.resolve(payload.user),
    Promise.resolve(payload.userFull),
    // * the read-only username says why: a cached language pack older than that string would show its key
    Promise.resolve(payload.user).then((user) => user.phone ? undefined : wordString('Teagram.Server.UsernameReadOnlyHelp'))
  ]);
  promiseCollector.collect(loadPromise);

  const [data] = createResource(() => loadPromise.then(([bioMaxLength, user, userFull, usernameHelp]) => ({bioMaxLength, user, userFull, usernameHelp})));

  return (
    <Show when={data()}>
      <EditProfileForm data={data()} connectedBot={payload.connectedBot} />
    </Show>
  );
};

export default EditProfileTab;

type FormData = {
  bioMaxLength: number,
  user: User.user,
  userFull: UserFull.userFull,
  usernameHelp: DocumentFragment
};

const EditProfileForm = (props: {
  data: FormData,
  connectedBot: MaybePromise<ConnectedBot.connectedBot | undefined>
}) => {
  const [tab] = useSuperTab<AppEditProfileTabType>();
  const {user, userFull, bioMaxLength} = props.data;
  const profilePeerId = rootScope.myId;

  tab.container.classList.add('edit-profile-container');

  const inputFields: InputField[] = [];

  const editPeer = new EditPeer({
    peerId: profilePeerId,
    inputFields,
    listenerSetter: tab.listenerSetter,
    middleware: tab.middlewareHelper.get()
  });

  tab.content.append(editPeer.nextBtn);

  let firstNameInputField: InputField;
  let lastNameInputField: InputField;
  let bioInputField: InputField;
  let usernameInputField: UsernameInputField;
  const displayNameMaxLength = () => useAppConfig()?.display_name_max_length;
  const configuredBioMaxLength = () => useAppConfig()?.bio_max_length ?? bioMaxLength;

  const trackInputField = (field: InputField) => {
    inputFields.push(field);
    tab.listenerSetter.add(field.input)('input', editPeer.handleChange);
  };

  const premium = usePremium();
  const [businessWorkHours, setBusinessWorkHours] = createSignal(userFull.business_work_hours);
  const [businessLocation, setBusinessLocation] = createSignal(userFull.business_location);
  const [connectedBot, setConnectedBot] = createSignal<ConnectedBot.connectedBot>();
  const [connectedBotLoaded, setConnectedBotLoaded] = createSignal(false);
  const [connectedBotLoadFailed, setConnectedBotLoadFailed] = createSignal(false);
  const [chatAutomationTitle, setChatAutomationTitle] = createSignal<JSX.Element>(i18n('Loading'));

  /** `open 24/7`, or how many days of the week have hours — the row's value. */
  const businessHoursSummary = () => {
    const hours = businessWorkHours() as BusinessWorkHours.businessWorkHours;
    if(OpeningHours.is24x7(hours)) {
      return i18n('BusinessHoursProfileFullOpen');
    }

    const openDays = OpeningHours.getDaysHours(hours.weekly_open).filter((periods) => periods.length);
    return i18n('Days', [openDays.length]);
  };

  let cleanedUp = false;
  let connectedBotVersion = 0;
  onCleanup(() => cleanedUp = true);
  const setConnectedBotFromUpdate = (bot?: ConnectedBot.connectedBot) => {
    if(cleanedUp) return;
    ++connectedBotVersion;
    setConnectedBot(bot);
    setConnectedBotLoadFailed(false);
    setConnectedBotLoaded(true);
  };

  const loadConnectedBot = async(promise: MaybePromise<ConnectedBot.connectedBot | undefined>) => {
    const requestVersion = ++connectedBotVersion;
    setConnectedBotLoadFailed(false);
    setConnectedBotLoaded(false);

    try {
      const bot = await Promise.resolve(promise);
      if(cleanedUp || requestVersion !== connectedBotVersion) {
        return false;
      }

      setConnectedBot(bot);
      setConnectedBotLoaded(true);
      return true;
    } catch{
      if(!cleanedUp && requestVersion === connectedBotVersion) {
        setConnectedBotLoadFailed(true);
      }

      return false;
    }
  };

  loadConnectedBot(props.connectedBot);

  let saveInProgress = false;
  const originalHandleChange = editPeer.handleChange;
  editPeer.handleChange = () => {
    if(cleanedUp) return;
    originalHandleChange();
    if(saveInProgress) {
      editPeer.nextBtn.disabled = true;
    }
  };

  const {setUsername: setPurchaseUsername, element: purchaseEl} = purchaseUsernameCaption();

  let chatAutomationTitleVersion = 0;
  createEffect(() => {
    const loaded = connectedBotLoaded();
    const failed = connectedBotLoadFailed();
    const bot = connectedBot();
    const version = ++chatAutomationTitleVersion;
    if(failed) {
      setChatAutomationTitle(i18n('ChatAutomation.LoadFailed'));
    } else if(!loaded) {
      setChatAutomationTitle(i18n('Loading'));
    } else if(!bot) {
      setChatAutomationTitle(i18n('ChatAutomation.Off'));
    } else {
      wrapPeerTitle({peerId: (bot.bot_id as UserId).toPeerId(false)}).then((title) => {
        if(!cleanedUp && version === chatAutomationTitleVersion) setChatAutomationTitle(title);
      });
    }
  });

  tab.listenerSetter.add(rootScope)('chat_automation_update', setConnectedBotFromUpdate);

  // The business sub-tabs write straight into the cached userFull, so the two rows
  // below follow along without re-opening Edit Profile.
  tab.listenerSetter.add(rootScope)('user_full_update', async(userId) => {
    if(userId !== rootScope.myId.toUserId()) return;

    const fresh = await tab.managers.appProfileManager.getCachedFullUser(userId);
    if(cleanedUp || !fresh) return;

    setBusinessWorkHours(fresh.business_work_hours);
    setBusinessLocation(fresh.business_location);
  });

  const openChatAutomation = async() => {
    if(cleanedUp) return;
    if(connectedBotLoadFailed()) {
      await loadConnectedBot(tab.managers.appBusinessManager.getConnectedBot(true));
      if(cleanedUp) return;
      if(!connectedBotLoaded()) {
        toastNew({langPackKey: 'Error.AnError'});
        return;
      }
    }

    if(!connectedBotLoaded()) {
      return;
    }

    tab.slider.createTab(hotReloadGuard.tabs.AppChatAutomationTab).open({connectedBot: connectedBot()});
  };

  const onSave = async() => {
    if(cleanedUp || saveInProgress) return;

    saveInProgress = true;
    editPeer.nextBtn.disabled = true;

    const profileValues = {
      firstName: firstNameInputField.value,
      lastName: lastNameInputField.value,
      about: bioInputField.value
    };
    const usernameValue = usernameInputField.value;
    const avatarUpload = editPeer.uploadAvatar;
    type WriteKind = 'profile' | 'username' | 'photo';
    const writes: Array<{kind: WriteKind, value?: unknown, promise: Promise<unknown>}> = [];
    const addWrite = (kind: WriteKind, value: unknown, write: () => Promise<unknown> | unknown) => {
      writes.push({kind, value, promise: Promise.resolve().then(write)});
    };

    addWrite('profile', profileValues, () => tab.managers.appProfileManager.updateProfile(
      profileValues.firstName,
      profileValues.lastName,
      profileValues.about
    ));

    if(avatarUpload) {
      const {file: fileFn, video: videoFn, videoStartTs} = avatarUpload;
      addWrite('photo', avatarUpload, async() => {
        const filePromise = fileFn();
        const videoPromise = videoFn?.();
        // Surface the upload to the profile's big avatar (progress ring + cancel +
        // collapse lock) for the duration of the upload.
        trackAvatarUpload(profilePeerId, {file: filePromise, video: videoPromise});
        const uploadResults = await Promise.allSettled([filePromise, videoPromise]);
        const uploadFailure = uploadResults.find((result) => result.status === 'rejected');
        if(uploadFailure?.status === 'rejected') {
          throw uploadFailure.reason;
        }

        const [file, video] = await Promise.all([filePromise, videoPromise]);
        return tab.managers.appProfileManager.uploadProfilePhoto({file, video, videoStartTs});
      });
    }

    if(usernameInputField.isValidToChange()) {
      addWrite('username', usernameValue, () => tab.managers.appUsersManager.updateUsername(usernameValue));
    }

    try {
      const results = await Promise.allSettled(writes.map((write) => write.promise));
      if(cleanedUp) return;

      let hasFailure = false;
      let hasNonUsernameFailure = false;
      results.forEach((result, index) => {
        const write = writes[index];
        if(result.status === 'rejected') {
          hasFailure = true;
          if(write.kind === 'username') {
            usernameInputField.setSaveError(usernameValue, getUsernameSaveErrorLangKey(result.reason));
          } else {
            hasNonUsernameFailure = true;
          }
          return;
        }

        switch(write.kind) {
          case 'profile': {
            firstNameInputField.originalValue = profileValues.firstName;
            lastNameInputField.originalValue = profileValues.lastName;
            bioInputField.originalValue = profileValues.about;
            break;
          }

          case 'username': {
            usernameInputField.originalValue = usernameValue;
            break;
          }

          case 'photo': {
            if(editPeer.uploadAvatar === write.value) {
              editPeer.uploadAvatar = undefined;
            }
            break;
          }
        }
      });

      editPeer.handleChange();

      if(hasNonUsernameFailure) {
        toastNew({langPackKey: 'Error.AnError'});
      }

      const hasUnsubmittedChanges =
        firstNameInputField.value !== profileValues.firstName ||
        lastNameInputField.value !== profileValues.lastName ||
        bioInputField.value !== profileValues.about ||
        usernameInputField.value !== usernameValue ||
        !!editPeer.uploadAvatar;
      if(!hasFailure && !usernameInputField.hasSaveError() && !hasUnsubmittedChanges) {
        tab.close();
      }
    } catch{
      if(!cleanedUp) {
        toastNew({langPackKey: 'Error.AnError'});
      }
    } finally {
      saveInProgress = false;
      if(!cleanedUp) {
        editPeer.nextBtn.removeAttribute('disabled');
      }
    }
  };

  attachClickEvent(editPeer.nextBtn, onSave, {listenerSetter: tab.listenerSetter});

  onMount(() => {
    firstNameInputField.setOriginalValue(user.first_name, true);
    lastNameInputField.setOriginalValue(user.last_name, true);
    bioInputField.setOriginalValue(userFull.about, true);
    usernameInputField.setOriginalValue(getPeerEditableUsername(user), true);
    editPeer.handleChange();
  });

  return (
    <>
      {editPeer.avatarEdit.container}

      <Section caption="Bio.Description">
        <div class="input-wrapper">
          <InputFieldTsx
            label="EditProfile.FirstNameLabel"
            name="first-name"
            maxLength={displayNameMaxLength()}
            instanceRef={(ref) => {
              firstNameInputField = ref;
              trackInputField(ref);
            }}
          />
          <InputFieldTsx
            label="Login.Register.LastName.Placeholder"
            name="last-name"
            maxLength={displayNameMaxLength()}
            instanceRef={(ref) => {
              lastNameInputField = ref;
              trackInputField(ref);
            }}
          />
          <InputFieldTsx
            label="EditProfile.BioLabel"
            name="bio"
            maxLength={configuredBioMaxLength()}
            instanceRef={(ref) => {
              bioInputField = ref;
              trackInputField(ref);
            }}
          />
        </div>
      </Section>

      <UsernameSection
        user={user}
        editPeer={editPeer}
        purchaseEl={purchaseEl}
        readOnlyHelp={props.data.usernameHelp}
        onPurchaseUsernameChange={setPurchaseUsername}
        isActive={() => !cleanedUp}
        usernameInputFieldRef={(ref) => {
          usernameInputField = ref;
          trackInputField(ref);
        }}
      />

      <UsernamesSection
        peerId={profilePeerId}
        peer={user}
        usernameInputField={usernameInputField}
      />

      <Section
        name="TelegramBusiness"
        caption={i18n(premium() ? 'TelegramBusinessSubscribedSubtitle' : 'TelegramBusinessSubtitle')}
      >
        <Row clickable={() => hotReloadGuard.tabs.openBusinessEditorTab(tab.slider, hotReloadGuard.tabs.AppBusinessHoursTab)}>
          <Row.Icon icon="time_filled" />
          <Row.Title
            titleRight={businessWorkHours() ? businessHoursSummary() : i18n('Off')}
            titleRightSecondary
          >
            {i18n('BusinessHours')}
          </Row.Title>
        </Row>
        <Row clickable={() => hotReloadGuard.tabs.openBusinessEditorTab(tab.slider, hotReloadGuard.tabs.AppBusinessLocationTab)}>
          <Row.Icon icon="location_filled" />
          <Row.Title
            titleRight={businessLocation()?.address || i18n('Off')}
            titleRightSecondary
          >
            {i18n('BusinessLocation')}
          </Row.Title>
        </Row>
      </Section>

      <Section
        name="ChatAutomation.Title"
        caption="ChatAutomation.ProfileDescription"
      >
        <Row
          disabled={!connectedBotLoaded() && !connectedBotLoadFailed()}
          clickable={openChatAutomation}
        >
          <Row.Icon icon="bot_filled" />
          <Row.Title titleRight={!connectedBot() && <span class="primary">{chatAutomationTitle()}</span>}>
            {connectedBot() ? chatAutomationTitle() : i18n('ChatAutomation.ProfileLabel')}
          </Row.Title>
        </Row>
      </Section>
    </>
  );
};

const UsernameSection = (props: {
  user: User.user,
  editPeer: EditPeer,
  purchaseEl: HTMLElement,
  readOnlyHelp: DocumentFragment,
  onPurchaseUsernameChange: (username: string) => void,
  isActive: () => boolean,
  usernameInputFieldRef: (ref: UsernameInputField) => void
}) => {
  const [tab] = useSuperTab<AppEditProfileTabType>();
  const signsInWithUsername = !props.user.phone;

  const onChange = () => {
    props.editPeer.handleChange();
    const error = inputField.error;
    const isPurchase = error?.type === 'USERNAME_PURCHASE_AVAILABLE';
    props.onPurchaseUsernameChange(isPurchase ? inputField.value : undefined);
  };

  const inputField = new UsernameInputField({
    label: 'EditProfile.Username.Label',
    name: 'username',
    plainText: true,
    listenerSetter: tab.listenerSetter,
    onChange,
    isActive: props.isActive,
    availableText: 'EditProfile.Username.Available',
    takenText: 'EditProfile.Username.Taken',
    invalidText: 'EditProfile.Username.Invalid'
  }, tab.managers);

  props.usernameInputFieldRef(inputField);
  (inputField.input as HTMLInputElement).readOnly = signsInWithUsername;

  const captionContent = (() => {
    if(signsInWithUsername) {
      // * spelled out too: with no wording loaded the caption would show the key
      return props.readOnlyHelp ?? 'Changing your username isn\'t available on this server.';
    }

    const fragment = document.createDocumentFragment();
    fragment.append(props.purchaseEl, i18n('UsernameHelp'));
    return fragment;
  })();

  return (
    <Section
      name="EditAccount.Username"
      caption={captionContent}
    >
      <div class="input-wrapper">
        {inputField.container}
      </div>
    </Section>
  );
};
