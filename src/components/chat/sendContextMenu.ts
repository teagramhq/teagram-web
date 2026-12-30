import contextMenuController from '@helpers/contextMenuController';
import {attachContextMenuListener} from '@helpers/dom/attachContextMenuListener';
import cancelEvent from '@helpers/dom/cancelEvent';
import ListenerSetter from '@helpers/listenerSetter';
import {getMiddleware, Middleware, MiddlewareHelper} from '@helpers/middleware';
import {AvailableEffect, Reaction} from '@layer';
import {logger} from '@lib/logger';
import rootScope from '@lib/rootScope';
import {ButtonMenuItemOptionsVerifiable, ButtonMenuSync} from '@components/buttonMenu';
import ChatContextMenu from '@components/chat/contextMenu';
import {ChatReactionsMenu} from '@components/chat/reactionsMenu';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import type {ButtonMenuDirection} from '@components/buttonMenuToggle';
import {getOverlayRoot} from '@helpers/appWindow';
import {positionMenuTrigger} from '@helpers/positionMenu';
import {bindManagersToSession} from '@lib/accounts/bindManagersToAccount';
import verifyMenuItem from '@helpers/verifyMenuItem';

const log = logger('SendMenu');

/**
 * A send button's menu lives in the overlay root like every other menu, placed against the button:
 * inside the composer or a popup it would be cut off by whatever clips them. Not being inside them, it
 * does not go away with them either, so it closes when `middleware` (its owner's) is cleaned
 */
export function mountSendMenu(element: HTMLElement, trigger: HTMLElement, direction: ButtonMenuDirection, middleware: Middleware) {
  getOverlayRoot().append(element);
  positionMenuTrigger(trigger, element, direction, {bottom: 8});
  middleware.onClean(() => {
    if(element.classList.contains('active')) contextMenuController.close();
  });
}

export default class SendMenu {
  private isSelf: boolean;
  private peerId: PeerId;
  private element: HTMLElement;
  private middlewareHelper: MiddlewareHelper;
  // * the menu being built or open
  private openingHelper: MiddlewareHelper;

  constructor(private options: {
    onSilentClick: () => void,
    middleware: Middleware,
    openSide: ButtonMenuDirection,
    onContextElement: HTMLElement,
    onOpen?: () => boolean,
    onToggle?: (open: boolean) => void,
    withEffects?: () => boolean,
    // * no room past the menu's end: the effects bar keeps over the menu, with no bubble at the button
    effectsWithinMenu?: () => boolean,
    effect?: () => DocId,
    onEffect?: (effect: DocId) => void
  }) {
    this.middlewareHelper = options.middleware.create();
    this.createMenu();
  }

  public setPeerParams(params: {peerId: PeerId}) {
    // * a menu belongs to the chat it was opened in
    if(this.peerId !== params.peerId) {
      this.openingHelper?.destroy();
      if(this.element.classList.contains('active')) contextMenuController.close();
    }

    this.peerId = params.peerId;
    this.isSelf = params.peerId === rootScope.myId;
  }

  private createButtons(): ButtonMenuItemOptionsVerifiable[] {
    return [{
      icon: 'mute',
      text: 'Chat.Send.WithoutSound',
      onClick: this.options.onSilentClick,
      verify: () => !this.isSelf
    }, {
      icon: 'crossround',
      text: 'Effect.Remove',
      danger: true,
      onClick: () => this.options.onEffect(undefined),
      verify: () => !!this.options.effect?.()
    }];
  }

  private createMenu() {
    this.middlewareHelper.clean();
    const menuMiddleware = this.middlewareHelper.get();

    const listenerSetter = new ListenerSetter();
    menuMiddleware.onClean(() => {
      listenerSetter.removeAll();
    });

    this.createButtons();
    const buttons = this.createButtons();
    const element = this.element = ButtonMenuSync({buttons, listenerSetter});
    element.classList.add('menu-send', this.options.openSide);

    attachContextMenuListener({
      element: this.options.onContextElement,
      callback: async(e) => {
        const managers = bindManagersToSession(rootScope.managers);
        if(this.options.onOpen && !this.options.onOpen()) {
          return;
        }

        cancelEvent(e);
        this.openingHelper?.destroy();
        const middlewareHelper = this.openingHelper = getMiddleware();
        const middleware = middlewareHelper.get();

        const shown = await Promise.all(buttons.map(async(button) => {
          const result = await verifyMenuItem(button);
          button.element.classList.toggle('hide', !result);
          return result;
        }));
        // * the chat changed or the owner went away meanwhile, or there is nothing to offer
        // * (Saved Messages): no empty menu
        if(!middleware() || !menuMiddleware() || !shown.some(Boolean)) {
          middlewareHelper.destroy();
          return;
        }

        const trigger = this.options.onContextElement;
        element.classList.toggle('effects-within-menu', !!this.options.effectsWithinMenu?.());
        mountSendMenu(element, trigger, this.options.openSide, menuMiddleware);

        // * there is none until the strip is in; the menu may close first
        let reactionsCallbacks: ReturnType<typeof ChatContextMenu.appendReactionsMenu> = undefined;
        this.options.onToggle?.(true);
        contextMenuController.openBtnMenu(element, () => {
          this.options.onToggle?.(false);
          reactionsCallbacks?.onClose();
          middlewareHelper.destroy();
          // * not when it closes because its owner is being destroyed
          if(menuMiddleware()) this.createMenu();
          setTimeout(() => {
            element.remove();
          }, 400);
        }, trigger);

        // * the effects strip joins the open menu once the server has answered, which sending without
        // * sound does not wait for
        if(!this.options.withEffects?.()) {
          return;
        }

        let effects: AvailableEffect[];
        try {
          effects = await managers.appReactionsManager.getAvailableEffects();
        } catch(err) {
          log.error('the effects were not loaded', err);
          return;
        }

        // * no strip on a server that has no effects, nor on a menu closed meanwhile
        if(!effects.length || !middleware()) {
          return;
        }

        const reactionsMenuPosition = 'horizontal';
        const reactionsMenu = new ChatReactionsMenu({
          managers,
          type: reactionsMenuPosition,
          middleware,
          onFinish: async(reaction) => {
            contextMenuController.close();
            reaction = await reaction;
            if(!reaction) {
              return;
            }

            const stickerDocId = (reaction as Reaction.reactionCustomEmoji).document_id;
            if(!rootScope.premium && !reactionsMenu.freeCustomEmoji.has(stickerDocId)) {
              hotReloadGuard.showPremiumPopup({feature: 'premium_stickers'});
              return;
            }

            const availableEffects = await managers.appReactionsManager.getAvailableEffects();
            const availableEffect = availableEffects.find((effect) => effect.effect_sticker_id === stickerDocId);
            this.options.onEffect(availableEffect.id);
          },
          isEffects: true
        });

        await reactionsMenu.init();
        if(!middleware()) {
          return;
        }

        // * the items move into a wrapper beside the strip, which takes the focus from the one holding it
        const focused = element.ownerDocument.activeElement as HTMLElement;
        reactionsCallbacks = ChatContextMenu.appendReactionsMenu({element: element, reactionsMenu, reactionsMenuPosition});
        if(element.contains(focused)) focused.focus();
        reactionsCallbacks.onAfterInit();
      },
      listenerSetter
    });
  }
};
