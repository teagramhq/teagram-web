type HostedFragmentLink = {type: number, host?: string};

type Confirmation<Context> = {
  confirmed: boolean,
  context?: Context,
  dispose?: () => void
};

type CrossServerFragmentRouterOptions<Link extends HostedFragmentLink, Server, Context> = {
  defaultHost: string,
  decode: (fragment: string) => Promise<Link | undefined>,
  getHash: () => string,
  confirm: (host: string, signal: AbortSignal, isCurrent: () => boolean) => Promise<Confirmation<Context>>,
  resolveServer: (host: string, signal: AbortSignal) => Promise<Server | undefined>,
  open: (link: Link, server: Server, context: Context | undefined, signal: AbortSignal) => Promise<void> | void,
  onCancel?: (fragment: string) => void,
  onError?: (error: unknown) => void
};

export function createCrossServerFragmentRouter<Link extends HostedFragmentLink, Server, Context = undefined>(
  options: CrossServerFragmentRouterOptions<Link, Server, Context>
) {
  let sequence = 0;
  let activeController: AbortController | undefined;
  let disposeActive: (() => void) | undefined;
  let removeListeners: (() => void) | undefined;
  let activeRequest: {fragment: string, promise: Promise<boolean>, controller: AbortController} | undefined;

  const invalidate = () => {
    sequence++;
    activeController?.abort();
    activeController = undefined;
    disposeActive?.();
    disposeActive = undefined;
    activeRequest = undefined;
  };

  const route = (fragment: string): Promise<boolean> => {
    if(activeRequest?.fragment === fragment && !activeRequest.controller.signal.aborted) {
      return activeRequest.promise;
    }

    invalidate();
    const request = sequence;
    const controller = activeController = new AbortController();
    const isCurrent = () => request === sequence && !controller.signal.aborted;

    const active: {fragment: string, promise: Promise<boolean>, controller: AbortController} = {
      fragment,
      promise: Promise.resolve(false),
      controller
    };
    const promise = (async() => {
      let link: Link | undefined;
      try {
        link = await options.decode(fragment);
      } catch(error) {
        if(isCurrent()) options.onError?.(error);
        return false;
      }

      if(!isCurrent() || !link?.host || link.host === options.defaultHost || link.type === 5) return false;
      const isCurrentTarget = () => isCurrent() && options.getHash() === fragment;
      if(!isCurrentTarget()) return false;

      let confirmation: Confirmation<Context>;
      try {
        confirmation = await options.confirm(link.host, controller.signal, isCurrentTarget);
      } catch(error) {
        if(isCurrent()) options.onError?.(error);
        return true;
      }
      if(!isCurrentTarget()) {
        confirmation.dispose?.();
        return activeRequest && activeRequest !== active ? activeRequest.promise : false;
      }
      disposeActive = confirmation.dispose;
      if(!confirmation.confirmed) {
        disposeActive?.();
        disposeActive = undefined;
        options.onCancel?.(fragment);
        return false;
      }

      let server: Server;
      try {
        const resolvedServer = await options.resolveServer(link.host, controller.signal);
        if(!resolvedServer) {
          disposeActive?.();
          disposeActive = undefined;
          options.onCancel?.(fragment);
          return false;
        }
        server = resolvedServer;
      } catch(error) {
        if(isCurrentTarget()) options.onError?.(error);
        disposeActive?.();
        disposeActive = undefined;
        return isCurrentTarget() ? true : activeRequest && activeRequest !== active ? activeRequest.promise : false;
      }

      if(!isCurrentTarget()) {
        return activeRequest && activeRequest !== active ? activeRequest.promise : false;
      }
      try {
        await options.open(link, server, confirmation.context, controller.signal);
        disposeActive?.();
        disposeActive = undefined;
      } catch(error) {
        if(isCurrentTarget()) options.onError?.(error);
        disposeActive?.();
        disposeActive = undefined;
        if(!isCurrentTarget()) return activeRequest && activeRequest !== active ? activeRequest.promise : false;
      }
      return true;
    })().finally(() => {
      if(activeRequest === active) activeRequest = undefined;
    });
    active.promise = promise;
    activeRequest = active;
    return promise;
  };

  const onLocationChange = () => { void route(options.getHash()); };

  return {
    route,
    listen(target: Window = window) {
      if(removeListeners) return removeListeners;
      target.addEventListener('hashchange', onLocationChange);
      target.addEventListener('popstate', onLocationChange);
      removeListeners = () => {
        target.removeEventListener('hashchange', onLocationChange);
        target.removeEventListener('popstate', onLocationChange);
        removeListeners = undefined;
      };
      return removeListeners;
    },
    cancel() {
      invalidate();
    },
    dispose() {
      invalidate();
      removeListeners?.();
    }
  };
}
