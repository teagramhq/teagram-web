import {render} from 'solid-js/web';
import SidebarSlider, {SliderSuperTab} from '@components/slider';
import rootScope from '@lib/rootScope';
import type AppSearchSuper from '@components/appSearchSuper';
import type {SearchSuperMediaType} from '@components/appSearchSuper';
import SolidJSHotReloadGuardProvider from '@lib/solidjs/hotReloadGuardProvider';
import {PromiseCollector} from '@components/solidJsTabs/promiseCollector';
import {SuperTabProvider} from '@components/solidJsTabs/superTabProvider';
import {openThenPrepareSharedMediaTab} from './sharedMediaTabHelpers';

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

      await promiseCollectorHelper.await();
    })();
  }

  public async init() {
    await this.ensureRendered();
  }

  public async ensureRendered() {
    await this._render();
    this.applyPeerQuery();
  }

  public open(...args: Parameters<typeof this['init']>) {
    if(this._openPromise) {
      const selectionPromise = this.slider.selectTab(this);
      return Promise.all([this._openPromise, selectionPromise]).then(() => {});
    }

    return this.openAndPrepare(() => super.open(...args));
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
      console.error('open tab error', error);
    }
  }

  private openAndPrepare(openTab: () => Promise<unknown>) {
    if(this._openPromise) return this._openPromise;

    const openPromise = openThenPrepareSharedMediaTab(
      openTab,
      async() => {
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
              const applyProfile = await this.fillProfileElements();
              applyProfile?.();
              profileApplied = true;
              await this.loadSidebarMedia(true);
              if(this.peerId === peerId && this.threadId === threadId) {
                this._preparedContext = {peerId, threadId};
              }
            } catch(error) {
              if(!profileApplied && this.peerId === peerId && this.threadId === threadId) {
                this.peerChanged = true;
              }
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
      }
    );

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

    if(this._impl) {
      this.applyPeerQuery();
    } else if(!this.slider.sidebarEl.inert) {
      this._render().then(() => this.applyPeerQuery());
    }

    return true;
  }

  public fillProfileElements() {
    const promise = this._impl ? this._impl.fillProfileElements() : this._render().then(() => this._impl.fillProfileElements());
    return promise.catch((error) => {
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
    if(this._impl) return this._impl.setSearchTab(type);
    this._render().then(() => this._impl.setSearchTab(type));
  }

  public setLoadMutex(promise: Promise<any>) {
    if(this._impl) return this._impl.setLoadMutex(promise);
    this._render().then(() => this._impl.setLoadMutex(promise));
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
    this.destroyable = true;
    this.onCloseAfterTimeout();
  }

  public static async open(slider: SidebarSlider, peerId: PeerId, noProfile?: boolean) {
    const tab = slider.createTab(AppSharedMediaTab, true);
    tab.noProfile = noProfile;
    tab.isFirst = true;
    tab.setPeer(peerId);
    return tab.open();
  }
}
