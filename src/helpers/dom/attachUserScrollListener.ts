import type ListenerSetter from '@helpers/listenerSetter';
import debounce from '@helpers/schedulers/debounce';

/**
 * Calls back on the user's own scrolling of `container`: a wheel, a touch, one of `keys` or a drag of
 * the scrollbar. `scroll` alone is not input: the page fires it too, as when the browser pulls back a
 * position past the end, and a list too short to overflow fires none. Once per gesture, or a request
 * refused while the gesture still goes on would be followed by another.
 */
export default function attachUserScrollListener(
  container: HTMLElement,
  listenerSetter: ListenerSetter,
  keys: string[],
  callback: () => void
) {
  const onUserScroll = debounce(callback, 300, true, false);
  const listen = listenerSetter.add(container);
  listen('wheel', (e) => {
    // zoom, which a trackpad pinch also sends as ctrl + wheel
    if(!e.ctrlKey && !e.metaKey) {
      onUserScroll();
    }
  }, {passive: true});
  // Stays a pinch until the next first finger: the one left down moves too.
  let pinching = false;
  listen('touchstart', (e) => {
    pinching = e.touches.length > 1;
  }, {passive: true});
  listen('touchmove', () => {
    if(!pinching) {
      onUserScroll();
    }
  }, {passive: true});
  listen('keydown', (e) => {
    if(keys.includes(e.key)) {
      onUserScroll();
    }
  });

  // A drag of the scrollbar shows only `scroll`, so it counts while the button
  // is held. Captured: the drawn thumb stops its `mousedown` from bubbling.
  let dragging = false;
  listen('mousedown', (e) => {
    dragging = e.button === 0;
  }, {capture: true});
  listenerSetter.add(window)('mouseup', () => {
    dragging = false;
  }, {capture: true});
  listen('scroll', () => {
    if(dragging) {
      onUserScroll();
    }
  }, {passive: true});
}
