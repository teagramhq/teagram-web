import {afterEach, describe, expect, it, vi} from 'vitest';
import {createFragmentLink, encodeFragmentLink as encodeValidatedFragmentLink, type FragmentLinkInput} from '@/lib/fragmentLink';
import {createBootCrossServerRouter} from '@/lib/crossServerFragmentBoot';

const encodeFragmentLink = (link: FragmentLinkInput) => encodeValidatedFragmentLink(createFragmentLink(link));

describe('cross-server profile boot', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
    history.replaceState(history.state, '', '/');
  });

  it('does not carry the source account number into the linked profile tab', async() => {
    const replace = vi.fn();
    const targetWindow = {
      sessionStorage: {clear: vi.fn(), setItem: vi.fn()},
      opener: window,
      location: {replace},
      close: vi.fn()
    } as unknown as Window;
    vi.spyOn(window, 'open').mockReturnValue(targetWindow);

    const createButton = (label: string, onClick: () => void) => {
      const button = document.createElement('button');
      button.textContent = label;
      button.addEventListener('click', onClick);
      return button;
    };
    const router = createBootCrossServerRouter('web.teagram.io', {
      showPanel() {
        const shell = document.createElement('div');
        const card = document.createElement('section');
        shell.append(card);
        document.body.append(shell);
        return {shell, card};
      },
      createButton,
      addError: vi.fn()
    });
    const fragment = encodeFragmentLink({type: 1, host: 'chat.example', username: 'alice'});
    history.replaceState(history.state, '', `/?account=2${fragment}`);

    try {
      const routing = router.route(fragment);
      await vi.waitFor(() => expect(Array.from(document.querySelectorAll('button'))
      .some((button) => button.textContent === 'Confirm and open')).toBe(true));
      Array.from(document.querySelectorAll('button'))
      .find((button) => button.textContent === 'Confirm and open')!.click();
      await routing;

      expect(replace).toHaveBeenCalledOnce();
      expect(new URL(replace.mock.calls[0][0]).searchParams.has('account')).toBe(false);
    } finally {
      router.dispose();
    }
  });
});
