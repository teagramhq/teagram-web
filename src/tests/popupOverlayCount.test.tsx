import {useContext} from 'solid-js';
import PopupElement, {createPopup, PopupContext, PopupContextValue} from '@components/popups/indexTsx';
import overlayCounter from '@helpers/overlayCounter';

/** Opens a popup and hands back its context. With `show={false}` it is built but never shown. */
function open(show?: boolean) {
  let context: PopupContextValue;
  function Grab() {
    context = useContext(PopupContext);
    return null as any;
  }

  createPopup(() => (
    <PopupElement show={show}>
      <Grab />
    </PopupElement>
  ));
  return context;
}

describe('popup overlay count', () => {
  it('keeps the chat held back when a popup that never showed is destroyed', async() => {
    const shown = open();
    await vi.waitFor(() => expect(overlayCounter.isOverlayActive).toBe(true), {timeout: 30_000});

    const neverShown = open(false);
    expect(PopupElement.POPUPS).toHaveLength(2);
    neverShown.destroy();
    await vi.waitFor(() => expect(PopupElement.POPUPS).toHaveLength(1));

    expect(overlayCounter.isOverlayActive).toBe(true);

    shown.destroy();
    await vi.waitFor(() => expect(overlayCounter.isOverlayActive).toBe(false));
  });
});
