import {writeFileSync} from 'node:fs';
import type {Locator, Page, TestInfo} from '@playwright/test';

export type PrivateAuthDiagnosticAction = 'server-selection-next' | 'registration-create-account';

export type DiscoveryDiagnostic = {
  tracked: boolean,
  started?: number,
  pending?: number,
  completed?: number,
  failed?: number
};

async function attachSafeBrowserState(testInfo: TestInfo, state: unknown) {
  try {
    const path = testInfo.outputPath('safe-browser-state.json');
    writeFileSync(path, JSON.stringify(state) || '{}', {mode: 0o600});
    await testInfo.attach('safe-browser-state.json', {path, contentType: 'application/json'});
  } catch(error) {
    const errorName = error instanceof Error &&
      ['Error', 'TypeError', 'RangeError', 'SystemError', 'TimeoutError', 'AbortError'].includes(error.name) ? error.name : 'Error';
    console.warn(`[private-auth-diagnostic] safe state attachment failed (${errorName})`);
    // Diagnostics are optional and must not prevent the original browser action.
  }
}

async function readPrivateAuthSnapshot(
  page: Page,
  action: PrivateAuthDiagnosticAction,
  discovery: DiscoveryDiagnostic
) {
  try {
    return await page.evaluate(async({action, discovery}) => {
      const buttons = [...document.querySelectorAll('button')];
      const expectedButtonText = action === 'server-selection-next' ? 'Next' : 'Create account';
      const button = buttons.find((candidate) => candidate.textContent?.trim() === expectedButtonText);
      const serverInput = document.querySelector<HTMLInputElement>('#server-address');
      const usernameInput = document.querySelector<HTMLInputElement>('input[aria-label="Username"]');
      const displayNameInput = document.querySelector<HTMLInputElement>('input[aria-label="Display name"]');
      const passwordInput = document.querySelector<HTMLInputElement>('input[aria-label="Password"]');
      const confirmPasswordInput = document.querySelector<HTMLInputElement>('input[aria-label="Confirm password"]');
      const inviteInput = document.querySelector<HTMLInputElement>('input[aria-label="Invite link or code"]');
      const proxy = (window as any).apiManagerProxy;
      const appConfig = proxy?.appConfig;
      const registrationConfigFailed = !!document.querySelector('[class*="registrationConfigError"]');
      const appConfigState = registrationConfigFailed ? 'rejected' : appConfig === undefined ? 'not-requested' :
        typeof appConfig.then === 'function' ? 'pending' : 'resolved';
      const configuredMode = appConfigState === 'resolved' &&
        (appConfig.registration_mode === 'open' || appConfig.registration_mode === 'invite' || appConfig.registration_mode === 'closed') ?
        appConfig.registration_mode : 'unknown';
      const usernameValidity = !usernameInput?.value ? 'empty' : usernameInput.disabled ? 'disabled' :
        usernameInput.getAttribute('aria-invalid') === 'true' || usernameInput.classList.contains('error') ? 'invalid' :
          appConfigState === 'pending' ? 'pending-config' : appConfigState === 'resolved' ? 'accepted' : 'unknown';

      let serverSelection: {
        available: boolean,
        phase?: string,
        changing?: boolean,
        locked?: boolean,
        retryable?: boolean,
        errorKey?: string
      } = {available: false};
      try {
        const moduleUrl = new URL('/src/config/serverSelection.ts', location.origin).href;
        const module = await import(moduleUrl);
        const state = module.getServerSelectionAction()?.getState();
        if(state) {
          serverSelection = {
            available: true,
            phase: state.phase,
            changing: !!state.changing,
            locked: !!state.locked,
            retryable: !!state.retryable,
            ...(typeof state.errorKey === 'string' && /^Teagram\.Server\.[A-Za-z]+$/.test(state.errorKey) ?
              {errorKey: state.errorKey} : {})
          };
        }
      } catch{
        serverSelection = {available: false};
      }

      const activeServerId = (window as any).__TEAGRAM_ACTIVE_SERVER_ID__;
      const serverProfile = activeServerId === 'default' ? 'default' :
        typeof activeServerId === 'string' && activeServerId.startsWith('custom-') ? 'custom' : 'unavailable';
      const passwordPresent = !!passwordInput?.value;
      const confirmationPresent = !!confirmPasswordInput?.value;
      const passwordsMatch = passwordPresent && confirmationPresent && passwordInput?.value === confirmPasswordInput?.value;
      const displayNameValidity = !displayNameInput?.value.trim() ? 'empty' :
        displayNameInput.getAttribute('aria-invalid') === 'true' || displayNameInput.classList.contains('error') ? 'invalid' : 'valid';

      return {
        button: {
          present: !!button,
          disabled: button ? button.disabled : undefined,
          ariaDisabled: button ? button.getAttribute('aria-disabled') === 'true' : undefined
        },
        appConfig: appConfigState,
        registrationMode: configuredMode,
        serverProfile,
        serverSelection,
        discovery,
        validation: {
          serverAddress: {
            present: !!serverInput?.value.trim(),
            invalid: serverInput?.getAttribute('aria-invalid') === 'true'
          },
          username: {
            present: !!usernameInput?.value,
            validity: usernameValidity,
            invalid: usernameInput?.getAttribute('aria-invalid') === 'true',
            disabled: usernameInput?.disabled
          },
          displayName: {
            present: !!displayNameInput?.value.trim(),
            validity: displayNameValidity,
            invalid: displayNameInput?.getAttribute('aria-invalid') === 'true' || displayNameInput?.classList.contains('error')
          },
          passwordPresent,
          passwordsMatch,
          invitePresent: !!inviteInput?.value.trim()
        }
      };
    }, {action, discovery});
  } catch(error) {
    const errorName = error instanceof Error && ['Error', 'TimeoutError', 'TypeError'].includes(error.name) ? error.name : 'Error';
    return {capture: 'unavailable', errorType: errorName};
  }
}

export async function clickWithPrivateAuthDiagnostics(
  page: Page,
  testInfo: TestInfo,
  locator: Locator,
  action: PrivateAuthDiagnosticAction,
  discovery: DiscoveryDiagnostic | (() => DiscoveryDiagnostic) = {tracked: false}
) {
  const getDiscovery = () => typeof discovery === 'function' ? discovery() : discovery;
  const before = await readPrivateAuthSnapshot(page, action, getDiscovery());
  await attachSafeBrowserState(testInfo, {action, before});
  try {
    await locator.click();
  } catch(error) {
    const after = await readPrivateAuthSnapshot(page, action, getDiscovery());
    const diagnostic = {action, before, after};
    await attachSafeBrowserState(testInfo, diagnostic);
    console.info(`[private-auth-diagnostic] ${JSON.stringify(diagnostic)}`);
    throw error;
  }
}
