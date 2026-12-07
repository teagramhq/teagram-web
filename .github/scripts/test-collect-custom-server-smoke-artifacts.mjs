import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const rootDirectory = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const collectorPath = join(rootDirectory, '.github/scripts/collect-custom-server-smoke-artifacts.mjs');

test('publishes only safe browser-state fields from auth-smoke attachments', () => {
  const runnerTemp = mkdtempSync(join(tmpdir(), 'teagram-custom-server-diagnostics-test-'));
  try {
    const outputDirectory = join(runnerTemp, 'browser-results');
    const serverSelectionTestDirectory = join(outputDirectory, 'customServerLocalSignIn.spec.ts-guest-signup');
    const defaultServerTestDirectory = join(outputDirectory, 'customServerLocalSignIn.spec.ts-default-server-signups');
    const enabledNextTestDirectory = join(outputDirectory, 'customServerLocalSignIn.spec.ts-enabled-next');
    const disabledClickTestDirectory = join(outputDirectory, 'userInvites.spec.ts-disabled-click');
    const registrationTestDirectory = join(outputDirectory, 'userInvites.spec.ts-refused-invite');
    mkdirSync(serverSelectionTestDirectory, {recursive: true});
    mkdirSync(defaultServerTestDirectory, {recursive: true});
    mkdirSync(enabledNextTestDirectory, {recursive: true});
    mkdirSync(disabledClickTestDirectory, {recursive: true});
    mkdirSync(registrationTestDirectory, {recursive: true});
    writeFileSync(join(serverSelectionTestDirectory, 'safe-browser-state.json'), JSON.stringify({
      action: 'server-selection-next',
      scenario: 'custom-server-guest-signup',
      before: {
        button: {present: true, disabled: true, ariaDisabled: true, label: 'Next'},
        appConfig: 'pending',
        serverProfile: 'default',
        serverSelection: {
          available: true,
          phase: 'selecting',
          changing: false,
          locked: false,
          retryable: false,
          errorKey: 'Teagram.Server.AddressInvalid',
          host: 'private.example.test'
        },
        discovery: {tracked: true, started: 1, pending: 1, completed: 0, failed: 0, rawPayload: 'RAW_NETWORK_PAYLOAD'},
        validation: {
          serverAddress: {present: true, invalid: false},
          username: {present: true, validity: 'accepted', invalid: false, hasValidInput: true, value: 'Guest_Test_123'},
          displayName: {present: false, validity: 'empty', invalid: false},
          passwordPresent: false,
          passwordsMatch: false,
          invitePresent: false,
          inviteSecret: 'INVITE_SECRET',
          password: 'TEST_PASSWORD'
        },
        appConfigPayload: {username_pattern: 'RAW_APP_CONFIG'}
      },
      after: {
        button: {present: true, disabled: true, label: 'Next'},
        appConfig: 'pending',
        serverProfile: 'default',
        serverSelection: {available: true, phase: 'selecting', errorKey: 'Teagram.Server.AddressInvalid'},
        discovery: {tracked: true, started: 1, pending: 1, completed: 0, failed: 0},
        validation: {username: {present: true, validity: 'accepted', invalid: false}}
      }
    }));
    for(const scenario of [
      'default-server-primary-signup',
      'default-server-target-signup'
    ]) {
      writeFileSync(join(defaultServerTestDirectory, `safe-browser-state-${scenario}.json`), JSON.stringify({
        action: 'server-selection-next',
        scenario,
        before: {
          button: {present: true, disabled: true},
          appConfig: 'pending',
          validation: {username: {present: true, hasValidInput: true}}
        },
        latest: {
          button: {present: true, disabled: true},
          appConfig: 'resolved',
          validation: {username: {present: true, hasValidInput: false}}
        },
        after: {
          button: {present: true, disabled: true},
          appConfig: 'resolved',
          validation: {username: {present: true, hasValidInput: false}}
        }
      }));
    }
    writeFileSync(join(disabledClickTestDirectory, 'safe-browser-state-diagnostic-disabled-click.json'), JSON.stringify({
      action: 'server-selection-next',
      scenario: 'diagnostic-disabled-click',
      before: {
        button: {present: true, disabled: true},
        appConfig: 'pending',
        validation: {username: {present: true, hasValidInput: true}}
      },
      latest: {
        button: {present: true, disabled: true},
        appConfig: 'resolved',
        validation: {username: {present: true, hasValidInput: false}}
      },
      finalCaptureFailure: {capture: 'unavailable', errorType: 'Error'}
    }));
    writeFileSync(join(registrationTestDirectory, 'safe-browser-state.json'), JSON.stringify({
      action: 'registration-create-account',
      scenario: 'refused-invite-registration',
      before: {
        button: {present: true, disabled: false, label: 'Create account'},
        appConfig: 'resolved',
        registrationMode: 'invite',
        serverProfile: 'default',
        serverSelection: {available: false, host: 'private.example.test'},
        discovery: {tracked: false, rawPayload: 'RAW_NETWORK_PAYLOAD'},
        validation: {
          username: {present: true, validity: 'accepted', hasValidInput: true, value: 'refused_invite_user'},
          displayName: {present: true, validity: 'valid'},
          passwordPresent: true,
          passwordsMatch: true,
          invitePresent: true,
          inviteSecret: 'INVITE_SECRET'
        },
        appConfigPayload: {username_pattern: 'RAW_APP_CONFIG'}
      },
      after: {
        button: {present: true, disabled: false},
        appConfig: 'resolved',
        registrationMode: 'invite',
        validation: {username: {present: true, validity: 'accepted', hasValidInput: true}}
      }
    }));
    writeFileSync(join(enabledNextTestDirectory, 'safe-browser-state.json'), JSON.stringify({
      action: 'server-selection-next',
      scenario: 'diagnostic-enabled-next',
      before: {
        button: {present: true, disabled: false, ariaDisabled: false},
        appConfig: 'resolved',
        serverProfile: 'custom',
        serverSelection: {available: true, phase: 'selecting', changing: false, locked: false, retryable: false},
        discovery: {tracked: true, started: 0, pending: 0, completed: 0, failed: 0},
        validation: {
          serverAddress: {present: true, invalid: false},
          username: {present: true, validity: 'accepted', invalid: false, disabled: false}
        }
      }
    }));

    const githubOutput = join(runnerTemp, 'github-output');
    const privateAuthReportPath = join(runnerTemp, 'private-auth-playwright-report.json');
    const customServerReportPath = join(runnerTemp, 'custom-server-playwright-report.json');
    writeFileSync(privateAuthReportPath, JSON.stringify({
      suites: [{
        specs: [{
          title: 'a refused invite keeps the registration details and shows the shared error',
          file: 'userInvites.spec.ts',
          tests: [{results: [{
            status: 'failed',
            errors: [{
              message: `Error: expect(locator).toHaveText() failed: ${'INVITE_SECRET_SENTINEL'}`,
              location: {line: 987, column: 7}
            }],
            steps: [{
              title: 'submit refused invite and verify its rejection',
              error: {message: `Error: ${'INVITE_SECRET_SENTINEL'}`}
            }]
          }, {
            status: 'failed',
            errors: [{
              message: 'Error: afterEach teardown failed',
              location: {line: 1002, column: 5}
            }],
            steps: [{
              title: 'submit refused invite and verify its rejection'
            }, {
              title: 'After Hooks',
              error: {message: 'Error: afterEach teardown failed'}
            }]
          }]}]
        }]
      }]
    }));
    writeFileSync(customServerReportPath, JSON.stringify({suites: []}));
    execFileSync(process.execPath, [collectorPath], {
      cwd: rootDirectory,
      env: {
        ...process.env,
        RUNNER_TEMP: runnerTemp,
        TWEB_PRIVATE_AUTH_OUTPUT_DIR: outputDirectory,
        TWEB_PRIVATE_AUTH_JSON_REPORT: privateAuthReportPath,
        TWEB_CUSTOM_SERVER_JSON_REPORT: customServerReportPath,
        TWEB_CUSTOM_SERVER_SMOKE_OUTCOME: 'failure',
        TWEB_STARTUP_OUTCOME: 'success',
        TWEB_MIGRATION_OUTCOME: 'success',
        GITHUB_OUTPUT: githubOutput
      },
      stdio: 'pipe'
    });

    const outputFields = readFileSync(githubOutput, 'utf8').trim().split(/\r?\n/);
    const artifactPath = outputFields.find((line) => line.startsWith('artifact_path='))?.slice('artifact_path='.length);
    assert.ok(artifactPath, 'collector should stage diagnostics from the auth smoke');

    const browserState = JSON.parse(readFileSync(join(artifactPath, 'browser-state.json'), 'utf8'));
    const errorContext = readFileSync(join(artifactPath, 'error-context.md'), 'utf8');
    assert.equal(browserState.length, 6);
    const serverSelectionState = browserState.find(({action, scenario}) => action === 'server-selection-next' && scenario === 'custom-server-guest-signup');
    const registrationState = browserState.find(({action}) => action === 'registration-create-account');
    const enabledNextState = browserState.find(({action, scenario}) => action === 'server-selection-next' && scenario === 'diagnostic-enabled-next');
    const disabledClickState = browserState.find(({action, scenario}) => action === 'server-selection-next' && scenario === 'diagnostic-disabled-click');
    const defaultServerStates = browserState.filter(({scenario}) => scenario?.startsWith('default-server-'));
    assert.ok(serverSelectionState);
    assert.ok(registrationState);
    assert.ok(enabledNextState);
    assert.ok(disabledClickState);
    assert.equal(defaultServerStates.length, 2);
    assert.deepEqual(defaultServerStates.map(({scenario}) => scenario).sort(), [
      'default-server-primary-signup',
      'default-server-target-signup'
    ]);
    assert.equal(disabledClickState.latest.validation.username.hasValidInput, false);
    assert.deepEqual(disabledClickState.finalCaptureFailure, {capture: 'unavailable', errorType: 'Error'});
    assert.equal(serverSelectionState.before.button.disabled, true);
    assert.equal(serverSelectionState.before.button.ariaDisabled, true);
    assert.equal(enabledNextState.before.button.disabled, false);
    assert.equal(serverSelectionState.before.appConfig, 'pending');
    assert.equal(serverSelectionState.scenario, 'custom-server-guest-signup');
    assert.deepEqual(serverSelectionState.before.serverSelection, {
      available: true,
      phase: 'selecting',
      changing: false,
      locked: false,
      retryable: false,
      errorKey: 'Teagram.Server.AddressInvalid'
    });
    assert.deepEqual(serverSelectionState.before.discovery, {
      tracked: true,
      started: 1,
      pending: 1,
      completed: 0,
      failed: 0
    });
    assert.deepEqual(serverSelectionState.before.validation.username, {
      present: true,
      validity: 'accepted',
      invalid: false,
      hasValidInput: true
    });
    assert.equal(defaultServerStates[0].latest.appConfig, 'resolved');
    assert.equal(defaultServerStates[0].latest.validation.username.hasValidInput, false);
    assert.equal(registrationState.before.button.disabled, false);
    assert.equal(registrationState.scenario, 'refused-invite-registration');
    assert.equal(registrationState.before.appConfig, 'resolved');
    assert.equal(registrationState.before.registrationMode, 'invite');
    assert.equal(registrationState.before.validation.username.hasValidInput, true);
    assert.equal(registrationState.before.validation.passwordsMatch, true);
    assert.equal(registrationState.before.validation.invitePresent, true);
    assert.match(errorContext, /Test 1: a refused invite keeps the registration details and shows the shared error/);
    assert.match(errorContext, /Failure 1 step: submit refused invite and verify its rejection/);
    assert.match(errorContext, /Failure 2 location: e2e\/userInvites\.spec\.ts:1002:5/);
    assert.doesNotMatch(errorContext, /Failure 2 step: submit refused invite and verify its rejection/);
    assert.match(errorContext, /toHaveText/);
    assert.doesNotMatch(errorContext, /INVITE_SECRET_SENTINEL/);
    assert.equal(existsSync(privateAuthReportPath), false);
    assert.equal(existsSync(customServerReportPath), false);
    assert.doesNotMatch(JSON.stringify(browserState), /private\.example|RAW_NETWORK_PAYLOAD|RAW_APP_CONFIG|INVITE_SECRET|TEST_PASSWORD|Guest_Test_123|refused_invite_user/);
  } finally {
    rmSync(runnerTemp, {recursive: true, force: true});
  }
});
