import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({focusControl: vi.fn()}));
vi.mock('@lib/settingsSearch/highlight', () => ({...mocks, highlightMenuControl: vi.fn(), highlightSettingsEntry: vi.fn()}));
vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({hotReloadGuard: vi.fn()}));

import {pointAtProfileField} from '@lib/settingsSearch/navigate';

const middleware = {};
const tab = {container: {}, middlewareHelper: {get: () => middleware}} as any;

describe('a settings link to a field of the profile editor', () => {
  beforeEach(() => vi.clearAllMocks());

  it('puts the caret in the field', () => {
    pointAtProfileField(tab, 'edit/bio');

    expect(mocks.focusControl).toHaveBeenCalledWith('EditProfile.BioLabel', {root: tab.container, middleware});
  });

  it('points at nothing for a path that names no control', () => {
    pointAtProfileField(tab, 'edit/nothing');

    expect(mocks.focusControl).not.toHaveBeenCalled();
  });
});
