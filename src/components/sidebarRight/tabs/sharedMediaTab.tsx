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
import noop from '@helpers/noop';
import deferredPromise, {CancellablePromise} from '@helpers/cancellablePromise';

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
  private _profilePromise: Promise<() => void>;
  private _readyPromise: Promise<void>;
  private _mediaPromise: Promise<any>;
  private _destroyed = false;
  /** the profile of the current peer is built and filled (fillProfileElements' apply): the column can show it */
  public isLoaded = false;
  private _loadedPromise: CancellablePromise<void>;
  private _peerQueryContext?: {peerId: PeerId, threadId: number};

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

      this.applyPeerQuery();
      this.scrollable.append(div);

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

  /**
   * Builds the profile before the column is shown. Media loading starts with it and can be awaited by
   * open() or by a deep link that needs the media tabs ready.
   */
  public ensureLoaded() {
    if(this._readyPromise) return this._readyPromise;

    const {peerId, threadId} = this;
    const readyPromise = this.fillProfileElements().then((apply) => {
      if(this._destroyed || this.peerId !== peerId || this.threadId !== threadId) return;

      apply?.();
      if(this._destroyed || this.peerId !== peerId || this.threadId !== threadId) return;

      this.isLoaded = true;
      this._loadedPromise?.resolve();
      this._mediaPromise = Promise.resolve(this.loadSidebarMedia(true));
    }).catch((error) => {
      if(this._readyPromise === readyPromise) this._readyPromise = undefined;
      throw error;
    });
    this._readyPromise = readyPromise;
    return readyPromise;
  }

  /** Settles once the current peer's profile has been applied. */
  public whenLoaded(): Promise<void> {
    if(this.isLoaded) return Promise.resolve();
    return this._loadedPromise ??= deferredPromise<void>();
  }

  public open(middleware?: () => boolean) {
    if(this._openPromise) {
      const selectionPromise = this.slider.selectTab(this);
      return Promise.all([this._openPromise, selectionPromise]).then(() => {});
    }

    return this.openAndPrepare(async() => {
      await this.ensureLoaded().catch((error) => console.error('open tab error', error));
      if(this._destroyed || (middleware && !middleware())) return;
      this.init = null;
      return (super.open as () => Promise<void>)();
    });
  }

  public openFromSidebarToggle() {
    return this.open();
  }

  private openAndPrepare(openTab: () => Promise<unknown>) {
    if(this._openPromise) return this._openPromise;

    const openPromise = openThenPrepareSharedMediaTab(openTab, async() => {
      const {peerId, threadId} = this;
      if(
        !this._initialLoadPromise ||
        this._initialLoadContext?.peerId !== peerId ||
        this._initialLoadContext.threadId !== threadId
      ) {
        const initialLoadPromise = (async() => {
          try {
            await this.ensureLoaded();
            await this._mediaPromise;
            if(this.peerId === peerId && this.threadId === threadId) {
              this._preparedContext = {peerId, threadId};
            }
          } catch(error) {
            if(this._initialLoadPromise === initialLoadPromise) {
              this._initialLoadPromise = undefined;
              this._initialLoadContext = undefined;
            }
            console.error('open tab error', error);
          }
        })();
        this._initialLoadPromise = initialLoadPromise;
        this._initialLoadContext = {peerId, threadId};
      }

      await this._initialLoadPromise;
    });

    const cachedOpenPromise = openPromise.finally(() => {
      if(this._openPromise === cachedOpenPromise) this._openPromise = undefined;
    });
    this._openPromise = cachedOpenPromise;
    return cachedOpenPromise;
  }

  public setPeer(peerId: PeerId, threadId?: number) {
    if(this.peerId === peerId && this.threadId === threadId) return false;

    this.peerId = peerId;
    this.threadId = threadId;
    this.noProfile ??= peerId === rootScope.myId;
    this.peerChanged = true;
    this._profilePromise = undefined;
    this._readyPromise = undefined;
    this._mediaPromise = undefined;
    this._initialLoadPromise = undefined;
    this._initialLoadContext = undefined;
    this._preparedContext = undefined;
    this.isLoaded = false;
    this._loadedPromise = undefined;

    if(this._impl) {
      this.applyPeerQuery();
    } else if(this.slider && !this.slider.sidebarEl.inert) {
      this._render().then(() => this.applyPeerQuery());
    }

    return true;
  }

  public fillProfileElements() {
    if(this._profilePromise) return this._profilePromise;
    const {peerId, threadId} = this;
    const profilePromise = (this._impl ? Promise.resolve() : this._render()).then(async() => {
      if(this._destroyed || this.peerId !== peerId || this.threadId !== threadId) return noop;
      const apply = await this._impl?.fillProfileElements();
      let applied = false;
      return () => {
        if(applied || this._destroyed || this.peerId !== peerId || this.threadId !== threadId) return;
        applied = true;
        apply?.();
        this.isLoaded = true;
        this._loadedPromise?.resolve();
      };
    }).catch((error) => {
      if(!this._destroyed && this.peerId === peerId && this.threadId === threadId) {
        this.peerChanged = true;
        this.isLoaded = false;
        if(this._initialLoadContext?.peerId === peerId && this._initialLoadContext.threadId === threadId) {
          this._initialLoadPromise = undefined;
          this._initialLoadContext = undefined;
        }
        if(this._preparedContext?.peerId === peerId && this._preparedContext.threadId === threadId) {
          this._preparedContext = undefined;
        }
      }

      if(this._profilePromise === profilePromise) this._profilePromise = undefined;
      throw error;
    });
    this._profilePromise = profilePromise;
    return profilePromise;
  }

  public loadSidebarMedia(single: boolean, justLoad?: boolean) {
    if(this._impl) return this._impl.loadSidebarMedia(single, justLoad);
    return this._render().then(() => this._impl?.loadSidebarMedia(single, justLoad));
  }

  public async setSearchTab(type: SearchSuperMediaType) {
    const {peerId, threadId} = this;
    await this.ensureLoaded();
    // * the first load chooses the default tab from its counters; a deep link takes over only after that choice
    await this._mediaPromise;
    if(this._destroyed || this.peerId !== peerId || this.threadId !== threadId) return;
    this._impl?.setSearchTab(type);
  }

  public setLoadMutex(promise: Promise<any>) {
    if(this._impl) return this._impl.setLoadMutex(promise);
    this._render().then(() => this._impl?.setLoadMutex(promise));
  }

  public get isInitialized() {
    return !!this._impl;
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

  public static async open(
    slider: SidebarSlider,
    peerId: PeerId,
    options: Partial<Pick<AppSharedMediaTab, 'noProfile' | 'isFirst' | 'isDialog' | 'openChatStack'>> = {}
  ) {
    const tab = slider.createTab(AppSharedMediaTab, true);
    tab.isFirst = true;
    Object.assign(tab, options);
    try {
      tab.setPeer(peerId);
      (await tab.fillProfileElements())();
      await (tab._mediaPromise = tab.loadSidebarMedia(true));
      tab._readyPromise = Promise.resolve();
    } catch(err) {
      // * not opened yet, so no slider closes it: it goes by itself, its listeners with it
      tab.destroy();
      throw err;
    }
    return tab.open();
  }
}
