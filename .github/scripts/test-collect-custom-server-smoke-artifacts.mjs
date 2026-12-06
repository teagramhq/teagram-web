import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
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
    const enabledNextTestDirectory = join(outputDirectory, 'customServerLocalSignIn.spec.ts-enabled-next');
    const registrationTestDirectory = join(outputDirectory, 'userInvites.spec.ts-refused-invite');
    mkdirSync(serverSelectionTestDirectory, {recursive: true});
    mkdirSync(enabledNextTestDirectory, {recursive: true});
    mkdirSync(registrationTestDirectory, {recursive: true});
    writeFileSync(join(serverSelectionTestDirectory, 'safe-browser-state.json'), JSON.stringify({
      action: 'server-selection-next',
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
          username: {present: true, validity: 'accepted', invalid: false, value: 'Guest_Test_123'},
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
    writeFileSync(join(registrationTestDirectory, 'safe-browser-state.json'), JSON.stringify({
      action: 'registration-create-account',
      before: {
        button: {present: true, disabled: true, label: 'Create account'},
        appConfig: 'pending',
        registrationMode: 'invite',
        serverProfile: 'custom',
        serverSelection: {available: false, host: 'private.example.test'},
        discovery: {tracked: false, rawPayload: 'RAW_NETWORK_PAYLOAD'},
        validation: {
          username: {present: true, validity: 'valid', value: 'refused_invite_user'},
          displayName: {present: true, validity: 'valid'},
          passwordPresent: true,
          passwordsMatch: true,
          invitePresent: true,
          inviteSecret: 'INVITE_SECRET'
        },
        appConfigPayload: {username_pattern: 'RAW_APP_CONFIG'}
      },
      after: {
        button: {present: true, disabled: true},
        appConfig: 'pending',
        registrationMode: 'invite',
        validation: {username: {present: true, validity: 'valid'}}
      }
    }));
    writeFileSync(join(enabledNextTestDirectory, 'safe-browser-state.json'), JSON.stringify({
      action: 'server-selection-next',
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
    execFileSync(process.execPath, [collectorPath], {
      cwd: rootDirectory,
      env: {
        ...process.env,
        RUNNER_TEMP: runnerTemp,
        TWEB_PRIVATE_AUTH_OUTPUT_DIR: outputDirectory,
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
    assert.equal(browserState.length, 3);
    const serverSelectionState = browserState.find(({action, before}) => action === 'server-selection-next' && before.button.disabled === true);
    const registrationState = browserState.find(({action}) => action === 'registration-create-account');
    const enabledNextState = browserState.find(({action, before}) => action === 'server-selection-next' && before.button.disabled === false);
    assert.ok(serverSelectionState);
    assert.ok(registrationState);
    assert.ok(enabledNextState);
    assert.equal(serverSelectionState.before.button.disabled, true);
    assert.equal(serverSelectionState.before.button.ariaDisabled, true);
    assert.equal(enabledNextState.before.button.disabled, false);
    assert.equal(serverSelectionState.before.appConfig, 'pending');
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
      invalid: false
    });
    assert.equal(registrationState.before.button.disabled, true);
    assert.equal(registrationState.before.appConfig, 'pending');
    assert.equal(registrationState.before.registrationMode, 'invite');
    assert.equal(registrationState.before.validation.passwordsMatch, true);
    assert.equal(registrationState.before.validation.invitePresent, true);
    assert.doesNotMatch(JSON.stringify(browserState), /private\.example|RAW_NETWORK_PAYLOAD|RAW_APP_CONFIG|INVITE_SECRET|TEST_PASSWORD|Guest_Test_123|refused_invite_user/);
  } finally {
    rmSync(runnerTemp, {recursive: true, force: true});
  }
});
