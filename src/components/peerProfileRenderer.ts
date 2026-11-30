import {createComponent} from 'solid-js';
import type {Component, ParentComponent} from 'solid-js';
import {resolveFirst} from '@solid-primitives/refs';

export function renderPeerProfileElement<Props>(
  Profile: Component<Props>,
  props: Props,
  HotReloadGuardProvider: ParentComponent
) {
  const content = createComponent(HotReloadGuardProvider, {
    get children() {
      return createComponent(Profile, props);
    }
  });
  const resolved = resolveFirst(() => content);
  return resolved() as HTMLElement;
}
