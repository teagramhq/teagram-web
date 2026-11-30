import {createRoot} from 'solid-js';
import type {ParentComponent} from 'solid-js';
import {describe, expect, it, vi} from 'vitest';
import {renderPeerProfileElement} from '@components/peerProfileRenderer';
import {applyAfterProfilePreparation} from '@components/sidebarRight/tabs/sharedMediaTabHelpers';

const hotReloadGuard: ParentComponent = (props) => props.children;

describe('shared-media profile preparation', () => {
  it('renders one profile after retrying a failed profile fill', async() => {
    const scrollable = document.createElement('div');
    const error = new Error('profile request failed');
    const prepareProfile = vi.fn()
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce(undefined);
    const renderProfile = () => createRoot(() => renderPeerProfileElement(
      () => <div class="profile-container" />,
      {},
      hotReloadGuard
    ));
    const fillProfile = () => applyAfterProfilePreparation(
      prepareProfile(),
      () => scrollable.append(renderProfile())
    );

    await expect(fillProfile()).rejects.toBe(error);
    expect(scrollable.querySelectorAll('.profile-container')).toHaveLength(0);

    await fillProfile();

    expect(scrollable.querySelectorAll('.profile-container')).toHaveLength(1);
    expect(prepareProfile).toHaveBeenCalledTimes(2);
  });
});
