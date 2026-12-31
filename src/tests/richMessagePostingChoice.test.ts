vi.mock('@components/confirmationPopup', () => ({default: vi.fn()}));
vi.mock('@components/toast', () => ({toastNew: vi.fn()}));

import type {AppManagers} from '@lib/managers';
import type confirmationPopup from '@components/confirmationPopup';
import getRichMessagePostingChoice from '@components/chat/inputEditor/richMessagePostingChoice';

function makeManagers(state: {allowed: boolean, available: boolean, mode: 'disabled' | 'enabled' | 'premium'}) {
  return {
    appMessagesManager: {
      getRichMessagePostingState: vi.fn().mockResolvedValue(state)
    }
  } as unknown as AppManagers;
}

function makeDependencies(confirm = vi.fn().mockResolvedValue(undefined)) {
  return {
    confirm: confirm as unknown as typeof confirmationPopup,
    showError: vi.fn()
  };
}

describe('rich message posting choice', () => {
  test('offers only removing the formatting where posting it would take Premium', async() => {
    const dependencies = makeDependencies();
    const choice = await getRichMessagePostingChoice(makeManagers({
      allowed: false,
      available: true,
      mode: 'premium'
    }), dependencies);

    expect(choice).toBe('plain');
    expect(dependencies.confirm).toHaveBeenCalledWith(expect.objectContaining({
      titleLangKey: 'RichMessage.Unavailable.Title',
      button: {langKey: 'RichMessage.RemoveFormatting'}
    }));
  });

  test('keeps the rich message when posting is allowed', async() => {
    const dependencies = makeDependencies();
    const choice = await getRichMessagePostingChoice(makeManagers({
      allowed: true,
      available: true,
      mode: 'enabled'
    }), dependencies);

    expect(choice).toBe('rich');
    expect(dependencies.confirm).not.toHaveBeenCalled();
  });

  test('returns cancel when the confirmation is closed', async() => {
    const dependencies = makeDependencies(vi.fn().mockRejectedValue('closed'));
    const choice = await getRichMessagePostingChoice(makeManagers({
      allowed: false,
      available: true,
      mode: 'premium'
    }), dependencies);

    expect(choice).toBe('cancel');
  });

  test('offers removing the formatting in a footer when the rollout is disabled', async() => {
    const dependencies = makeDependencies();
    const choice = await getRichMessagePostingChoice(makeManagers({
      allowed: false,
      available: false,
      mode: 'disabled'
    }), dependencies);

    expect(choice).toBe('plain');
    expect(dependencies.confirm).toHaveBeenCalledWith({
      titleLangKey: 'RichMessage.Unavailable.Title',
      descriptionLangKey: 'RichMessage.Unavailable.Text',
      footer: true,
      button: {langKey: 'RichMessage.RemoveFormatting'},
      cancelButton: {langKey: 'Cancel', isSecondary: true}
    });
  });
});
