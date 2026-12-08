import {writeFileSync} from 'node:fs';
import type {Locator, Page, TestInfo} from '@playwright/test';

export type PrivateAuthDiagnosticAction = 'server-selection-next' | 'registration-create-account';
export type PrivateAuthDiagnosticScenario =
  | 'custom-server-guest-signup'
  | 'hosted-invite-existing-account'
  | 'default-server-primary-signup'
  | 'default-server-target-signup'
  | 'refused-invite-registration'
  | 'diagnostic-enabled-next'
  | 'diagnostic-attachment-failure'
  | 'diagnostic-delayed-config'
  | 'diagnostic-disabled-click';

function safeBrowserStateFileName(scenario?: PrivateAuthDiagnosticScenario) {
  return scenario ? `safe-browser-state-${scenario}.json` : 'safe-browser-state.json';
}

export type DiscoveryDiagnostic = {
  tracked: boolean,
  started?: number,
  pending?: number,
  completed?: number,
  failed?: number
};

function safeErrorName(error: unknown) {
  return error instanceof Error &&
    ['Error', 'TypeError', 'RangeError', 'SystemError', 'TimeoutError', 'AbortError'].includes(error.name) ? error.name : 'Error';
}

function writeSafeBrowserState(testInfo: TestInfo, state: unknown, scenario?: PrivateAuthDiagnosticScenario) {
  try {
    const path = testInfo.outputPath(safeBrowserStateFileName(scenario));
    writeFileSync(path, JSON.stringify(state) || '{}', {mode: 0o600});
    return path;
  } catch(error) {
    console.warn(`[private-auth-diagnostic] safe state attachment failed (${safeErrorName(error)})`);
    return undefined;
  }
}

async function attachSafeBrowserState(testInfo: TestInfo, state: unknown, scenario?: PrivateAuthDiagnosticScenario) {
  const fileName = safeBrowserStateFileName(scenario);
  const path = writeSafeBrowserState(testInfo, state, scenario);
  if(!path) return;
  try {
    await testInfo.attach(fileName, {path, contentType: 'application/json'});
  } catch(error) {
    console.warn(`[private-auth-diagnostic] safe state attachment failed (${safeErrorName(error)})`);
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
      const requestedAppConfigState = usernameInput?.dataset.privateAuthAppConfigState;
      const safeAppConfigStates = ['not-requested', 'pending', 'resolved', 'rejected'];
      const appConfigState = requestedAppConfigState && safeAppConfigStates.includes(requestedAppConfigState) ?
        requestedAppConfigState : 'unknown';
      const requestedRegistrationMode = usernameInput?.dataset.privateAuthRegistrationMode;
      const safeRegistrationModes = ['open', 'invite', 'closed'];
      const configuredMode = requestedRegistrationMode && safeRegistrationModes.includes(requestedRegistrationMode) ?
        requestedRegistrationMode : 'unknown';
      const requestedHasValidInput = usernameInput?.dataset.privateAuthHasValidInput;
      const usernameValidity = !usernameInput?.value ? 'empty' : usernameInput.disabled ? 'disabled' :
        usernameInput.getAttribute('aria-invalid') === 'true' || usernameInput.classList.contains('error') ? 'invalid' :
          appConfigState === 'pending' ? 'pending-config' : requestedHasValidInput === 'false' ? 'invalid' :
            appConfigState === 'resolved' ? 'accepted' : 'unknown';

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
            disabled: usernameInput?.disabled,
            ...(requestedHasValidInput === 'true' || requestedHasValidInput === 'false' ?
              {hasValidInput: requestedHasValidInput === 'true'} : {})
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
  discovery: DiscoveryDiagnostic | (() => DiscoveryDiagnostic) = {tracked: false},
  scenario?: PrivateAuthDiagnosticScenario,
  beforeClick?: () => Promise<void>,
  afterClick?: () => Promise<void>
) {
  const getDiscovery = () => typeof discovery === 'function' ? discovery() : discovery;
  const before = await readPrivateAuthSnapshot(page, action, getDiscovery());
  const diagnostic: {
    action: PrivateAuthDiagnosticAction,
    scenario?: PrivateAuthDiagnosticScenario,
    before: unknown,
    latest: unknown,
    after?: unknown,
    finalCaptureFailure?: unknown
  } = {
    action,
    ...(scenario ? {scenario} : {}),
    before,
    latest: before
  };
  let writeFailureReported = false;
  const persist = () => {
    try {
      const path = testInfo.outputPath(safeBrowserStateFileName(scenario));
      writeFileSync(path, JSON.stringify(diagnostic) || '{}', {mode: 0o600});
    } catch(error) {
      if(!writeFailureReported) {
        console.warn(`[private-auth-diagnostic] safe state attachment failed (${safeErrorName(error)})`);
        writeFailureReported = true;
      }
    }
  };
  await attachSafeBrowserState(testInfo, diagnostic, scenario);
  let sampling = false;
  let samplingFailureReported = false;
  let samplePromise = Promise.resolve();
  const monitor = setInterval(() => {
    if(sampling) return;
    sampling = true;
    samplePromise = readPrivateAuthSnapshot(page, action, getDiscovery()).then((latest) => {
      if(!('capture' in latest)) diagnostic.latest = latest;
      persist();
    }).catch((error) => {
      if(!samplingFailureReported) {
        console.warn(`[private-auth-diagnostic] safe state sampling failed (${safeErrorName(error)})`);
        samplingFailureReported = true;
      }
    }).finally(() => {
      sampling = false;
    });
  }, 100);
  const captureFinalState = async() => {
    const after = await readPrivateAuthSnapshot(page, action, getDiscovery());
    if('capture' in after) {
      diagnostic.finalCaptureFailure = after;
    } else {
      diagnostic.after = after;
      diagnostic.latest = after;
    }
    persist();
    await attachSafeBrowserState(testInfo, diagnostic, scenario);
  };
  try {
    await beforeClick?.();
    await locator.click();
    await afterClick?.();
    await captureFinalState();
  } catch(error) {
    clearInterval(monitor);
    await samplePromise;
    await captureFinalState();
    console.info(`[private-auth-diagnostic] ${JSON.stringify(diagnostic)}`);
    throw error;
  } finally {
    clearInterval(monitor);
    await samplePromise;
  }
}
