import serverKeyConfirmationStyles from './simpleConfirmation.scss?inline';
import PopupElement, {addCancelButton, createPopup, PopupButton} from '@components/popups/indexTsx';
import cancelEvent from '@helpers/dom/cancelEvent';
import {doubleRaf} from '@helpers/schedulers';
import {MessageEntity} from '@layer';
import {FormatterArguments, LangPackKey, i18n} from '@lib/langPack';
import {For, onCleanup, onMount} from 'solid-js';
import {ensureServerLangPackFallbacks} from '@components/popups/serverLangPackFallback';
import mergeEntities from '@lib/richTextProcessor/mergeEntities';
import parseEntities from '@lib/richTextProcessor/parseEntities';
import wrapRichText from '@lib/richTextProcessor/wrapRichText';
import rootScope from '@lib/rootScope';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';

const serverKeyConfirmationStyle = document.createElement('style');
serverKeyConfirmationStyle.textContent = serverKeyConfirmationStyles;
document.head.append(serverKeyConfirmationStyle);

let serverConfirmationId = 0;

// ! cant use PopupPeer/confirmationPopup because of awkward recursive dependencies.
// Originally lived in `src/pages/loginPage.ts` next to the `LoginPage` DOM helper;
// extracted here so the legacy `pages/` module tree could be removed in the
// SolidJS auth-flow refactor.
export function showSimpleConfirmationPopup(options: {
  titleLangKey: LangPackKey;
  descriptionLangKey: LangPackKey;
  descriptionArgs?: FormatterArguments;
  buttons: PopupButton[];
  onCloseAfterTimeout?: () => void;
}) {
  createPopup(() => (
    <PopupElement
      class="popup-peer popup-confirmation"
      closable
      onCloseAfterTimeout={options.onCloseAfterTimeout}
    >
      <PopupElement.Header>
        <PopupElement.Title title={options.titleLangKey} />
      </PopupElement.Header>
      <p class="popup-description">{i18n(options.descriptionLangKey, options.descriptionArgs)}</p>
      <PopupElement.Buttons>
        <For each={options.buttons}>{(button) => (
          <PopupElement.Button
            langKey={button.langKey}
            langArgs={button.langArgs}
            danger={button.isDanger}
            cancel={button.isCancel}
            callback={(e) => button.callback?.(e)}
          >{button.text}</PopupElement.Button>
        )}</For>
      </PopupElement.Buttons>
    </PopupElement>
  ));
}

/** Resolves when the user confirms, rejects on cancel or close. */
export default function simpleConfirmation(options: {
  titleLangKey: LangPackKey;
  descriptionLangKey: LangPackKey;
  descriptionArgs?: FormatterArguments;
  button: PopupButton
}) {
  return new Promise<void>((resolve, reject) => {
    let resolved = false;
    const settle = (accepted: boolean) => {
      if(resolved) return;
      resolved = true;
      accepted ? resolve() : reject();
    };

    const buttons = addCancelButton([options.button]);
    buttons.find((button) => button.isCancel).callback = () => settle(false);
    options.button.callback = () => settle(true);

    showSimpleConfirmationPopup({
      titleLangKey: options.titleLangKey,
      descriptionLangKey: options.descriptionLangKey,
      descriptionArgs: options.descriptionArgs,
      buttons,
      onCloseAfterTimeout: () => settle(false)
    });
  });
}

type ServerConfirmationOptions = {
  titleLangKey: LangPackKey;
  descriptionLangKey?: LangPackKey;
  descriptionText?: string;
  descriptionEntities?: MessageEntity[];
  descriptionArgs?: FormatterArguments;
  button: PopupButton;
  cancelLangKey?: LangPackKey;
  termsDialog?: boolean;
  focusTrap?: boolean;
  scrollable?: boolean;
  disableTextEnterConfirm?: boolean;
  verticalButtons?: boolean;
  extraContent?: HTMLElement | (() => HTMLElement);
  focusReturnTarget?: HTMLElement;
};

/** Confirmation UI for server identity and terms, retaining the Teagram-specific safety behavior. */
export const SimpleConfirmationPopup = {
  async show(options: ServerConfirmationOptions) {
    const managers = bindManagersToSession(rootScope.managers);
    if(options.titleLangKey.startsWith('Teagram.Server.')) {
      try {
        await ensureServerLangPackFallbacks();
      } catch(error) {
        console.error('Could not load server confirmation language fallbacks', error);
      }
    }

    const termsDialog = !!options.termsDialog;
    const focusTrap = termsDialog || !!options.focusTrap;
    const opener = options.focusReturnTarget ?? (termsDialog && document.activeElement instanceof HTMLElement ? document.activeElement : undefined);
    const description = document.createElement('p');
    description.classList.add('popup-description');
    if(options.descriptionText !== undefined) {
      const disabledEntities = new Set<MessageEntity['_']>([
        'messageEntityBotCommand',
        'messageEntityCashtag',
        'messageEntityHashtag',
        'messageEntityMention',
        'messageEntityMentionName',
        'messageEntityPhone'
      ]);
      const entities = mergeEntities(
        options.descriptionEntities ?? [],
        parseEntities(options.descriptionText).filter((entity) => entity._ === 'messageEntityUrl' || entity._ === 'messageEntityEmail')
      );
      description.append(wrapRichText(options.descriptionText, {
        entities,
        contextSite: 'Teagram',
        disabledEntities
      }));
      description.querySelectorAll('a').forEach((link) => {
        link.onclick = null;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      });
    } else if(options.descriptionLangKey) {
      description.append(i18n(options.descriptionLangKey, options.descriptionArgs));
    }

    const extraContent = typeof options.extraContent === 'function' ? options.extraContent() : options.extraContent;
    const buttons = termsDialog ? [
      {langKey: options.cancelLangKey || 'Decline', isCancel: true},
      options.button
    ] : addCancelButton([options.button]);
    let resolved = false;
    let accepted = false;
    let bodyElement: HTMLElement | undefined;
    let acceptButton: HTMLButtonElement | undefined;
    let resolveResult: () => void;
    let rejectResult: () => void;
    const result = new Promise<void>((res, rej) => {
      resolveResult = res;
      rejectResult = rej;
    });
    const settle = (didAccept: boolean) => {
      if(resolved) return;
      resolved = true;
      accepted = didAccept;
      didAccept ? resolveResult() : rejectResult();
    };
    const popupButtons = buttons.map((button) => ({
      ...button,
      callback: async(event: MouseEvent) => {
        const callbackResult = await button.callback?.(event);
        if(callbackResult === false) return false;
        settle(!button.isCancel);
        return callbackResult;
      }
    }));

    const installFocusBehavior = () => {
      if(!focusTrap || !bodyElement) return;
      const popup = bodyElement.closest<HTMLElement>('.popup');
      if(!popup) return;
      const dialog = popup.querySelector<HTMLElement>('.popup-container') || popup;
      const descriptionElement = popup.querySelector<HTMLElement>('.popup-description');
      dialog.tabIndex = -1;
      if(termsDialog) descriptionElement?.classList.add('terms-content');
      descriptionElement && (descriptionElement.tabIndex = 0);
      const title = popup.querySelector<HTMLElement>('.popup-title');
      if(title) {
        title.id = `simple-confirmation-title-${++serverConfirmationId}`;
      }

      const keepFocusInside = (event: FocusEvent) => {
        if(!popup.classList.contains('active') || popup.contains(event.target as Node)) return;
        descriptionElement?.focus();
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if(!popup.classList.contains('active')) return;
        if(event.key === 'Tab') {
          const focusable = Array.from(popup.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), [tabindex="0"]'));
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if(!first || !last) return;
          const activeElement = document.activeElement;
          if(event.shiftKey && (activeElement === first || !popup.contains(activeElement))) {
            cancelEvent(event);
            last.focus();
          } else if(!event.shiftKey && (activeElement === last || !popup.contains(activeElement))) {
            cancelEvent(event);
            first.focus();
          }
          return;
        }

        if(event.key === 'Enter' && !(event.target as HTMLElement).closest('a, button')) {
          cancelEvent(event);
          if(!options.disableTextEnterConfirm) acceptButton?.click();
        }
      };

      document.body.addEventListener('focusin', keepFocusInside, true);
      popup.addEventListener('keydown', onKeyDown, true);
      onCleanup(() => {
        document.body.removeEventListener('focusin', keepFocusInside, true);
        popup.removeEventListener('keydown', onKeyDown, true);
      });
      const focusAfterOpen = () => {
        if(!popup.classList.contains('active')) return;
        if(termsDialog) dialog.focus();
        else descriptionElement?.focus();
      };
      if(popup.classList.contains('active')) {
        void doubleRaf().then(focusAfterOpen);
      } else {
        const observer = new MutationObserver(() => {
          if(!popup.classList.contains('active')) return;
          observer.disconnect();
          void doubleRaf().then(focusAfterOpen);
        });
        observer.observe(popup, {attributes: true, attributeFilter: ['class']});
        onCleanup(() => observer.disconnect());
      }
    };

    createPopup(() => (
      <PopupElement
        managers={managers}
        class={`popup-peer popup-confirmation${termsDialog ? ' popup-terms' : ''}${options.disableTextEnterConfirm ? ' popup-key-confirmation' : ''}`}
        closable={false}
        onCloseAfterTimeout={() => {
          if(!resolved) settle(false);
          if(!accepted) opener?.focus();
        }}
      >
        <PopupElement.Header>
          <PopupElement.Title title={options.titleLangKey} />
        </PopupElement.Header>
        <PopupElement.Body ref={(element) => { bodyElement = element; }}>
          {(options.scrollable || termsDialog) ? (
            <PopupElement.Scrollable>
              {description}
              {extraContent}
            </PopupElement.Scrollable>
          ) : <>{description}{extraContent}</>}
        </PopupElement.Body>
        <PopupElement.Buttons class={options.verticalButtons ? 'is-vertical-layout' : undefined}>
          <For each={popupButtons}>{(button) => (
            <PopupElement.Button
              langKey={button.langKey}
              langArgs={button.langArgs}
              danger={button.isDanger}
              cancel={button.isCancel}
              callback={(event) => button.callback?.(event)}
              ref={(element) => {
                if(!button.isCancel) acceptButton = element;
              }}
            >{button.text}</PopupElement.Button>
          )}</For>
        </PopupElement.Buttons>
        <FocusBehavior onMountBehavior={installFocusBehavior} />
      </PopupElement>
    ));

    return result;
  }
};

function FocusBehavior(props: {onMountBehavior: () => void}) {
  onMount(props.onMountBehavior);
  return <></>;
}
