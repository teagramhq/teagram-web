import {beforeEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({focusControl: vi.fn(), highlightSettingsEntry: vi.fn()}));
vi.mock('@lib/settingsSearch/highlight', () => ({...mocks, highlightMenuControl: vi.fn()}));
vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({hotReloadGuard: vi.fn()}));

import {pointAtProfileField} from '@lib/settingsSearch/navigate';

const middleware = {};
const tab = {container: {}, middlewareHelper: {get: () => middleware}} as any;

describe('a settings link to a field of the profile editor', () => {
  beforeEach(() => vi.clearAllMocks());

  it('puts the caret in the field', () => {
    pointAtProfileField(tab, 'edit/bio');

    expect(mocks.focusControl).toHaveBeenCalledWith('EditProfile.BioLabel', {root: tab.container, middleware});
    expect(mocks.highlightSettingsEntry).not.toHaveBeenCalled();
  });

  it('flashes the personal channel, which is not a field to type in', () => {
    pointAtProfileField(tab, 'edit/channel');

    expect(mocks.highlightSettingsEntry).toHaveBeenCalledWith(tab, 'EditProfile.PersonalChannel.Title');
    expect(mocks.focusControl).not.toHaveBeenCalled();
  });

  it('points at nothing for a path that names no control', () => {
    pointAtProfileField(tab, 'edit/nothing');

    expect(mocks.focusControl).not.toHaveBeenCalled();
    expect(mocks.highlightSettingsEntry).not.toHaveBeenCalled();
  });
});
