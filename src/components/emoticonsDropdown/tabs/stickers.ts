import lottieLoader from '@lib/lottie/lottieLoader';
import {EmoticonsDropdown} from '..';
import findUpClassName from '@helpers/dom/findUpClassName';
import mediaSizes from '@helpers/mediaSizes';
import {Document, MessagesAllStickers, StickerSet} from '@layer';
import {MyDocument} from '@appManagers/appDocsManager';
import {ReadingManagers} from '@lib/managers';
import wrapEmojiText from '@lib/richTextProcessor/wrapEmojiText';
import rootScope from '@lib/rootScope';
import {putPreloader} from '@components/putPreloader';
import showStickersPopup from '@components/popups/stickers';
import {simulateClickEvent} from '@helpers/dom/clickEvent';
import VisibilityIntersector, {OnVisibilityChangeItem} from '@components/visibilityIntersector';
import apiManagerProxy from '@lib/apiManagerProxy';
import getStickerEffectThumb from '@appManagers/utils/stickers/getStickerEffectThumb';
import StickersTabCategory, {EmoticonsTabStyles} from '@components/emoticonsDropdown/category';
import EmoticonsTabC from '@components/emoticonsDropdown/tab';
import {i18n} from '@lib/langPack';
import {onCleanup} from 'solid-js';
import SuperStickerRenderer from '@components/emoticonsDropdown/tabs/SuperStickerRenderer';
import GroupSetController, {GROUP_SET_CATEGORY_ID, GroupSetState} from '@components/emoticonsDropdown/groupSet';
import {
  createGroupSetHeaderButton,
  getGroupSetTitle,
  isGroupSetHidden,
  openGroupSetTab,
  setGroupSetHidden
} from '@components/emoticonsDropdown/groupSetSection';
import Icon from '@components/icon';
import {getStickerSetInputById} from '@lib/appManagers/utils/stickers/getStickerSetInput';

type StickersTabItem = {element: HTMLElement, document: Document.document};
export default class StickersTab extends EmoticonsTabC<StickersTabCategory<StickersTabItem>, Document.document[]> {
  private stickerRenderer: SuperStickerRenderer;
  private groupSetController: GroupSetController;
  private groupSetHidden: boolean;

  constructor(managers: ReadingManagers) {
    super({
      managers,
      searchFetcher: async(value) => {
        if(!value) return [];
        return this.managers.appStickersManager.searchStickers(value);
      },
      groupFetcher: async(group) => {
        if(!group) return [];

        if(group._ === 'emojiGroupPremium') {
          return this.managers.appStickersManager.getPremiumStickers();
        }

        return this.managers.appStickersManager.getStickersByEmoticon({emoticon: group.emoticons, includeServerStickers: true});
      },
      processSearchResult: async({data: stickers, searching, grouping}) => {
        if(!stickers || (!searching && !grouping)) {
          return;
        }

        if(!stickers.length) {
          const span = i18n('NoStickersFound');
          span.classList.add('emoticons-not-found');
          return span;
        }

        const container = this.categoriesContainer.cloneNode(false) as HTMLElement;
        const category = this.createCategory({styles: EmoticonsTabStyles.Stickers});
        const promise = StickersTab.categoryAppendStickers(
          this,
          this.stickerRenderer,
          stickers.length,
          category,
          stickers
        );
        container.append(category.elements.container);

        let cleaned = false;
        onCleanup(() => {
          cleaned = true;
          category.middlewareHelper.destroy();
          this.clearCategoryItems(category, true);
        });

        await promise;

        if(!cleaned) {
          StickersTab._onCategoryVisibility(category, true);
        }

        return container;
      },
      // searchNoLoader: true,
      searchPlaceholder: 'SearchStickers',
      searchType: 'stickers'
    });

    this.container.classList.add('stickers-padding');
    this.content.id = 'content-stickers';
  }

  private initGroupSet() {
    this.groupSetController = new GroupSetController({
      managers: this.managers,
      listenerSetter: this.listenerSetter,
      getPeerId: () => this.emoticonsDropdown ? this.emoticonsDropdown.chatInput?.chat?.peerId : undefined,
      isHidden: (chatId, set) => isGroupSetHidden(chatId, set),
      isInstalled: (set) => !!this.categories[set.id],
      render: (state) => this.renderGroupSet(state),
      remove: () => this.deleteCategory(this.categories[GROUP_SET_CATEGORY_ID])
    });

    if(this.emoticonsDropdown) {
      this.listenerSetter.add(this.emoticonsDropdown)('opened', () => this.groupSetController.update());
      // the tab is built on the first open, after that open's event already fired
      this.groupSetController.update();
    }
  }

  /**
   * Reuses the menu tab's own click: it already handles making the category active and
   * scrolling the panel to it, including the bookkeeping that keeps the scroll spy quiet.
   */
  private scrollToGroupSet() {
    const menuTab = this.categories[GROUP_SET_CATEGORY_ID]?.elements.menuTab;
    if(menuTab) {
      simulateClickEvent(menuTab);
    }
  }

  /**
   * A collapsed section belongs below every other set, but sets keep arriving — the initial
   * load and later installs both append — so its place has to be reclaimed afterwards.
   */
  private repositionGroupSet() {
    const category = this.categories[GROUP_SET_CATEGORY_ID];
    if(category && this.groupSetHidden) {
      this.positionCategory(category, false);
    }
  }

  private renderGroupSet(state: GroupSetState) {
    const {set, canEdit, hidden} = state;
    this.groupSetHidden = hidden;
    const chatId = this.groupSetController.getCurrentChatId();
    const category = this.createCategory({
      id: GROUP_SET_CATEGORY_ID,
      stickerSet: set,
      title: getGroupSetTitle(set),
      styles: EmoticonsTabStyles.Stickers
    });

    category.elements.title.append(createGroupSetHeaderButton({
      canEdit,
      hidden,
      onClick: () => {
        if(canEdit) {
          openGroupSetTab(chatId, false);
          return;
        }

        setGroupSetHidden(chatId, set, false, !hidden);
        this.groupSetController.update().then(() => {
          // bringing it back should show it, not just move it up the list
          if(hidden) this.scrollToGroupSet();
        });
      }
    }));

    // hidden sections sink below the user's own sets, exactly like tdesktop's Hidden place
    this.positionCategory(category, !hidden);

    if(set) {
      StickersTab.categoryAppendStickers(
        this,
        this.stickerRenderer,
        set.count,
        category,
        this.managers.appStickersManager.getStickerSet(getStickerSetInputById(set))
        .then((stickerSet) => stickerSet.documents as MyDocument[])
      );

      this.renderStickerSetThumb({
        set,
        menuTabPadding: category.elements.menuTabPadding,
        middleware: category.middlewareHelper.get()
      });
    } else {
      // nothing configured yet: an empty section whose only job is to lead an admin to setup
      category.elements.container.classList.remove('hide');
      category.elements.menuTab.append(Icon('stickers_face'));
    }
  }

  public onPeerChanged() {
    if(!this.groupSetController) {
      return;
    }

    this.groupSetController.clear();
    // an open dropdown has to swap the set right away; a closed one resolves on its next open
    if(this.emoticonsDropdown?.isActive()) {
      this.groupSetController.update();
    }
  }

  public static _onCategoryVisibility = (category: StickersTabCategory<any>, visible: boolean) => {
    category.elements.items.replaceChildren(...(!visible ? [] : category.items.map(({element}) => element)));
    if(visible) {
      // remounting detaches+reattaches the cells - transferred placeholder
      // canvases lose their displayed frame until the next worker commit
      lottieLoader.nudgePresentWithin(category.elements.items);
    }
  };

  private onCategoryVisibility = ({target, visible}: OnVisibilityChangeItem) => {
    const category = this.categoriesMap.get(target);
    // the set's documents resolve asynchronously, so this can fire for a category that was
    // already deleted — leaving a chat drops the group's set that way
    if(!category) {
      return;
    }

    StickersTab._onCategoryVisibility(category, visible);
  };

  public init() {
    super.init();

    this.scrollable.onAdditionalScroll = () => {
      this.setTyping();
    };

    /* stickersDiv.addEventListener('mouseover', (e) => {
      let target = e.target as HTMLElement;

      if(target.tagName === 'CANVAS') { // turn on sticker
        let animation = lottieLoader.getAnimation(target.parentElement, EMOTICONSSTICKERGROUP);

        if(animation) {
          // @ts-ignore
          if(animation.currentFrame === animation.totalFrames - 1) {
            animation.goToAndPlay(0, true);
          } else {
            animation.play();
          }
        }
      }
    }); */

    const intersectionOptions = this.emoticonsDropdown.intersectionOptions;
    this.categoriesIntersector = new VisibilityIntersector(this.onCategoryVisibility, intersectionOptions);

    this.scrollable.container.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      if(findUpClassName(target, 'category-title')) {
        const container = findUpClassName(target, 'emoji-category');
        const category = this.categoriesMap.get(container);
        if(category.local) {
          return;
        }

        showStickersPopup(getStickerSetInputById(category.set), false, this.emoticonsDropdown.chatInput);
        return;
      }

      this.emoticonsDropdown.onMediaClick(e);
    });

    this.menuOnClickResult = EmoticonsDropdown.menuOnClick(this, this.menu, this.scrollable, this.menuScroll);

    const preloader = putPreloader(this.content, true);

    const promises = [
      this.managers.appStickersManager.getAllStickers().then((res) => {
        for(const set of (res as MessagesAllStickers.messagesAllStickers).sets) {
          StickersTab.renderStickerSet(this, this.stickerRenderer, set, false);
        }
      })
    ];

    Promise.race(promises).finally(() => {
      preloader.remove();
    });

    Promise.all(promises).finally(() => {
      this.mounted = true;
      this.setTyping();

      const firstCategory = this.categoriesMap.get(this.categoriesContainer.firstElementChild as HTMLElement);
      if(firstCategory) {
        this.menuOnClickResult.setActive(firstCategory);
      }

      this.repositionGroupSet();

      this.listenerSetter.add(rootScope)('stickers_installed', (set) => {
        if(!this.categories[set.id]) {
          StickersTab.renderStickerSet(this, this.stickerRenderer, set, true);
          this.repositionGroupSet();
          // installing the group's own set gives it a category of its own — the group one
          // beside it would be a duplicate
          this.groupSetController?.update();
        }
      });
    });

    this.stickerRenderer = this.createStickerRenderer();
    this.initGroupSet();

    this.listenerSetter.add(rootScope)('stickers_deleted', ({id}) => {
      const category = this.categories[id];
      this.deleteCategory(category);
      // uninstalling may turn a deduped group set into one worth showing on its own
      this.groupSetController?.update();
    });

    this.listenerSetter.add(rootScope)('stickers_top', this.postponedEvent((id) => {
      const category = this.categories[id];
      if(category) {
        this.positionCategory(category, true);
        this.emoticonsDropdown.addEventListener('openAfterLayout', () => {
          this.menuOnClickResult.setActiveStatic(category);
        }, {once: true});
      }
    }));

    this.listenerSetter.add(rootScope)('stickers_order', this.postponedEvent(({type, order}) => {
      if(type !== 'stickers') {
        return;
      }

      order.forEach((id) => {
        const category = this.categories[id];
        if(category) {
          this.positionCategory(category, false);
        }
      });
    }));

    this.listenerSetter.add(mediaSizes)('resize', this.resizeCategories);

    this.attachHelpers();

    this.init = null;
  }

  public deleteCategory(category: StickersTabCategory<StickersTabItem>) {
    const ret = super.deleteCategory(category);
    if(ret) {
      this.clearCategoryItems(category);
    }

    return ret;
  }

  private clearCategoryItems(category: StickersTabCategory<StickersTabItem>, noUnmount?: boolean) {
    if(!noUnmount) category.elements.items.replaceChildren();
    category.items.splice(0, Infinity).forEach(({element}) => this.stickerRenderer.unobserveAnimated(element));
  }

  public setTyping = (cancel = false) => {
    if(!cancel && (!this.emoticonsDropdown.isActive() || this.emoticonsDropdown.tab !== this)) {
      return;
    }

    rootScope.dispatchEvent('choosing_sticker', !cancel);
  };

  public onClosed() {
    this.setTyping(true);
  }

  public onOpened() {
    this.setTyping();
    this.resizeCategories();
  }

  public destroy() {
    // * made by init(): a tab never opened has none
    this.stickerRenderer?.destroy();
    super.destroy();
  }

  public static categoryAppendStickers(
    tab: EmoticonsTabC<any>,
    stickerRenderer: SuperStickerRenderer,
    count: number,
    category: StickersTabCategory<StickersTabItem>,
    promise: MaybePromise<MyDocument[]>
  ) {
    const {container} = category.elements;

    category.setCategoryItemsHeight(count);
    container.classList.remove('hide');

    return Promise.all([
      promise,
      apiManagerProxy.isPremiumFeaturesHidden()
    ]).then(([documents, isPremiumFeaturesHidden]) => {
      const isVisible = tab.isCategoryVisible(category);

      const elements = documents.map((document) => {
        if(isPremiumFeaturesHidden && getStickerEffectThumb(document)) {
          return;
        }

        const element = stickerRenderer.renderSticker(document, undefined, undefined, category.middlewareHelper.get());
        category.items.push({document, element});
        return element;
      }).filter(Boolean);

      if(isVisible) {
        category.elements.items.append(...elements);
      }
    });
  }

  public static async renderStickerSet(
    tab: EmoticonsTabC<any>,
    stickerRenderer: SuperStickerRenderer,
    set: StickerSet.stickerSet,
    prepend?: boolean
  ) {
    const category = tab.createCategory({
      stickerSet: set,
      title: wrapEmojiText(set.title),
      styles: EmoticonsTabStyles.Stickers
    });
    const {menuTabPadding} = category.elements;

    const promise = tab.managers.appStickersManager.getStickerSet(getStickerSetInputById(set));
    this.categoryAppendStickers(
      tab,
      stickerRenderer,
      set.count,
      category,
      promise.then((stickerSet) => stickerSet.documents as MyDocument[])
    );

    if(prepend !== undefined) {
      tab.positionCategory(category, prepend);
    }

    tab.renderStickerSetThumb({
      set,
      menuTabPadding,
      middleware: category.middlewareHelper.get()
    });
  }
}
