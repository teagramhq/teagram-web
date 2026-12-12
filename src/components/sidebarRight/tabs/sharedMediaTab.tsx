import {render} from 'solid-js/web';
import SidebarSlider, {SliderSuperTab} from '@components/slider';
import rootScope from '@lib/rootScope';
import type AppSearchSuper from '@components/appSearchSuper';
import type {SearchSuperMediaType} from '@components/appSearchSuper';
import SolidJSHotReloadGuardProvider from '@lib/solidjs/hotReloadGuardProvider';
import {PromiseCollector} from '@components/solidJsTabs/promiseCollector';
import {SuperTabProvider} from '@components/solidJsTabs/superTabProvider';
import {openThenPrepareSharedMediaTab} from './sharedMediaTabHelpers';
import type {ChatSetPeerOptions} from '@lib/appImManager';
import deferredPromise, {CancellablePromise} from '@helpers/cancellablePromise';
import {logger} from '@lib/logger';

const log = logger('SharedMediaTab');

export type SharedMediaImpl = {
  setQuery: () => void;
  fillProfileElements: () => Promise<() => void>;
  loadSidebarMedia: (single: boolean, justLoad?: boolean) => Promise<any>;
  setSearchTab: (type: SearchSuperMediaType) => void;
  setLoadMutex: (promise: Promise<any>) => void;
};

/**
 * sharedMedia is a stateful per-chat controller, not a payload-rendered tab: its
 * setPeer/fillProfileElements/etc. are called (sometimes synchronously, before
 * open) by chat.ts and others. So this thin class owns the public API + state and
 * bridges to the heavy, dynamically-imported (HMR) Solid component which attaches
 * `_impl` and builds the UI. The only sync-critical op (setQuery) is deferred to
 * the first render; everything else either runs immediately once `_impl` exists
 * or awaits the render.
 */
export default class AppSharedMediaTab extends SliderSuperTab {
  public peerId: PeerId;
  public threadId: number;
  public isFirst: boolean;
  public noProfile: boolean;
  // * false shows my own profile rather than Saved Messages
  public isDialog = true;
  // * what a chat opened from the profile goes back to
  public openChatStack: ChatSetPeerOptions['stack'];
  public peerChanged: boolean;
  public searchSuper: AppSearchSuper;

  private _impl: SharedMediaImpl;
  private _renderPromise: Promise<void>;
  private _initialLoadPromise: Promise<void>;
  private _initialLoadContext?: {peerId: PeerId, threadId: number};
  private _preparedContext?: {peerId: PeerId, threadId: number};
  private _openPromise?: Promise<void>;
  private _dispose: () => void;
  private _peerQueryContext?: {peerId: PeerId, threadId: number};
  private _readyPromise: Promise<void>;
  private _profilePromise: Promise<() => void>;
  private _destroyed = false;
  private _mediaPromise: Promise<any>;
  private _profileFilled = false;
  private _loadedPromise: CancellablePromise<void>;

  private applyPeerQuery() {
    if(!this._impl || this.peerId === undefined) return;

    if(this._peerQueryContext?.peerId === this.peerId && this._peerQueryContext.threadId === this.threadId) {
      return;
    }

    this._impl.setQuery();
    this._peerQueryContext = {peerId: this.peerId, threadId: this.threadId};
  }

  private _render() {
    if(this._renderPromise) return this._renderPromise;

    const div = document.createElement('div');

    return this._renderPromise = (async() => {
      const {default: Component} = await import('./sharedMedia');
      if(this._destroyed) return;

      const promiseCollectorHelper = PromiseCollector.createHelper();

      this._dispose = render(() => (
        <SolidJSHotReloadGuardProvider>
          <PromiseCollector onCollect={promiseCollectorHelper.onCollect}>
            <SuperTabProvider self={this}>
              <Component />
            </SuperTabProvider>
          </PromiseCollector>
        </SolidJSHotReloadGuardProvider>
      ), div);

      this.scrollable.append(div);
      this.applyPeerQuery();

      await promiseCollectorHelper.await();
    })();
  }

  public init() {
    return this.ensureLoaded();
  }

  public async ensureRendered() {
    await this._render();
    this.applyPeerQuery();
  }

  public open(middleware?: () => boolean) {
    if(this._openPromise) {
      const selectionPromise = this.slider.selectTab(this);
      return Promise.all([this._openPromise, selectionPromise]).then(() => {});
    }

    return this.openAndPrepare(async() => {
      // * a tab its chat has let go of is not opened
      if(this._destroyed) return;
      await (super.open as (middleware?: () => boolean) => Promise<void>)(middleware);
    });
  }

  public openFromSidebarToggle() {
    const selectionPromise = this.slider.selectTab(this);
    const openPromise = this.openAndPrepare(async() => {
      await this.initWithoutSelecting();
      await selectionPromise;
    });

    return Promise.all([openPromise, selectionPromise]).then(() => {});
  }

  private async initWithoutSelecting() {
    if(!this.init) return;

    try {
      const result = this.init();
      this.init = null;
      if(result instanceof Promise) await result;
    } catch(error) {
      log.error('open tab error', error);
    }
  }

  private openAndPrepare(openTab: () => Promise<unknown>) {
    if(this._openPromise) return this._openPromise;

    const openPromise = openThenPrepareSharedMediaTab(
      openTab,
      () => this.ensureInitialLoad()
    );

    const cachedOpenPromise = openPromise.finally(() => {
      if(this._openPromise === cachedOpenPromise) this._openPromise = undefined;
    });
    this._openPromise = cachedOpenPromise;
    return cachedOpenPromise;
  }

  /** Builds and fills the profile of the current peer once, and starts its shared media without waiting for them */
  public ensureLoaded(): Promise<void> {
    const {peerId, threadId} = this;
    return this._readyPromise ??= this.fillProfileElements().then((apply) => {
      if(this._destroyed || this.peerId !== peerId || this.threadId !== threadId) return;
      apply();
      this._profileFilled = true;
      this._loadedPromise?.resolve();
      this._mediaPromise = this.loadSidebarMedia(true);
    }).catch((error) => {
      // a failed profile is tried again by the next ensure
      this._readyPromise = undefined;
      throw error;
    });
  }

  private ensureInitialLoad(): Promise<void> {
    const peerId = this.peerId;
    const threadId = this.threadId;
    if(
      !this._initialLoadPromise ||
      this._initialLoadContext?.peerId !== peerId ||
      this._initialLoadContext.threadId !== threadId
    ) {
      const initialLoadPromise = (async() => {
        let profileApplied = false;
        try {
          await this.ensureLoaded();
          profileApplied = true;
          await this._mediaPromise;
          if(this.peerId === peerId && this.threadId === threadId) {
            this._preparedContext = {peerId, threadId};
          }
        } catch(error) {
          if(this.peerId === peerId && this.threadId === threadId) {
            // * a failed profile or media is prepared again by the next open, the profile included
            this.peerChanged = true;
            if(profileApplied) {
              this._readyPromise = undefined;
              this._profilePromise = undefined;
            }
          }
          if(this._initialLoadPromise === initialLoadPromise) {
            this._initialLoadPromise = undefined;
            this._initialLoadContext = undefined;
          }
          log.error('open tab error', error);
        }
      })();
      this._initialLoadPromise = initialLoadPromise;
      this._initialLoadContext = {peerId, threadId};
    }

    return this._initialLoadPromise;
  }

  public setPeer(peerId: PeerId, threadId?: number) {
    if(this.peerId === peerId && this.threadId === threadId) return false;

    this.peerId = peerId;
    this.threadId = threadId;
    this.noProfile ??= peerId === rootScope.myId;
    this.peerChanged = true;
    this._readyPromise = undefined;
    this._profilePromise = undefined;
    this._mediaPromise = undefined;
    this._profileFilled = false;
    this._loadedPromise = undefined;

    if(this._impl) {
      this.applyPeerQuery();
    } else if(this.slider && !this.slider.sidebarEl.inert) {
      this._render().then(() => this.applyPeerQuery());
    }

    return true;
  }

  public fillProfileElements() {
    // * one profile per peer: asked for again while it is on its way, it is the same one
    const {peerId, threadId} = this;
    return this._profilePromise ??= (this._impl ? this._impl.fillProfileElements() : this._render().then(() => this._impl?.fillProfileElements())).then((apply) => {
      if(!apply) return apply;

      // * applied once, and not at all once the tab has moved to another peer
      let applied = false;
      return () => {
        if(applied || this.peerId !== peerId || this.threadId !== threadId) return;
        applied = true;
        apply();
      };
    }).catch((error) => {
      this._profilePromise = undefined;
      this.peerChanged = true;
      if(this._initialLoadContext?.peerId === this.peerId && this._initialLoadContext.threadId === this.threadId) {
        this._initialLoadPromise = undefined;
        this._initialLoadContext = undefined;
      }
      if(this._preparedContext?.peerId === this.peerId && this._preparedContext.threadId === this.threadId) {
        this._preparedContext = undefined;
      }
      throw error;
    });
  }

  public loadSidebarMedia(single: boolean, justLoad?: boolean) {
    if(this._impl) return this._impl.loadSidebarMedia(single, justLoad);
    return this._render().then(() => this._impl.loadSidebarMedia(single, justLoad));
  }

  public setSearchTab(type: SearchSuperMediaType) {
    const select = () => {
      if(this._destroyed) return;
      if(this._impl) return this._impl.setSearchTab(type);
      return this._render().then(() => this._impl.setSearchTab(type));
    };

    // * the initial load picks its default tab first: the one asked for here is selected after it
    return this.ensureLoaded().then(() => this._mediaPromise).then(select, select);
  }

  public setLoadMutex(promise: Promise<any>) {
    if(this._impl) return this._impl.setLoadMutex(promise);
    this._render().then(() => this._impl.setLoadMutex(promise));
  }

  public get isInitialized() {
    return !!this._impl;
  }

  /** the profile of the current peer is built and filled: the column can show it */
  public get isLoaded() {
    return this._profileFilled;
  }

  /** Settles once the profile of the current peer is filled - without starting that, as `ensureLoaded` does */
  public whenLoaded(): Promise<void> {
    if(this.isLoaded) return Promise.resolve();
    return this._loadedPromise ??= deferredPromise<void>();
  }

  public get isPrepared() {
    return !this.peerChanged &&
      this._preparedContext?.peerId === this.peerId &&
      this._preparedContext?.threadId === this.threadId;
  }

  onOpenAfterTimeout() {
    super.onOpenAfterTimeout();

    this.scrollable.onScroll();
  }

  onCloseAfterTimeout() {
    super.onCloseAfterTimeout();

    if(this.destroyable) {
      this.searchSuper?.destroy();
    }

    this._dispose?.();
  }

  public destroy() {
    this._destroyed = true;
    this.destroyable = true;
    this.onCloseAfterTimeout();
  }

  public static async open(slider: SidebarSlider, peerId: PeerId, options: {
    noProfile?: boolean,
    isFirst?: boolean,
    isDialog?: boolean,
    openChatStack?: ChatSetPeerOptions['stack']
  } = {}) {
    const tab = slider.createTab(AppSharedMediaTab, true);
    tab.noProfile = options.noProfile;
    tab.isFirst = options.isFirst ?? true;
    tab.isDialog = options.isDialog ?? true;
    tab.openChatStack = options.openChatStack;
    tab.setPeer(peerId);
    return tab.open();
  }
}
