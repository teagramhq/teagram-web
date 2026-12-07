// @vitest-environment node
import {build} from 'esbuild';
import {relative, resolve} from 'node:path';

const root = resolve(__dirname, '../..');

test('call settings, call engines and active-call UI stay out of chat-list startup bundles', async() => {
  const result = await build({
    absWorkingDir: root,
    entryPoints: ['src/lib/appImManager.ts'],
    bundle: true,
    write: false,
    metafile: true,
    tsconfig: 'tsconfig.json',
    platform: 'browser',
    format: 'esm',
    splitting: true,
    outdir: 'out',
    packages: 'external',
    plugins: [{
      name: 'startup-call-device-bundle-boundary',
      setup(build) {
        build.onResolve({filter: /.*/}, (args) => {
          if(args.kind === 'dynamic-import' || args.path.includes('?') ||
            /\.(?:scss|css|svg|png|jpe?g|webp|gif|woff2?|ttf|wasm|bin|mp[34]|webm|tgs|json)$/.test(args.path)) {
            return {path: args.path, external: true};
          }
        });
      }
    }]
  });

  const startupInputs = Object.keys(result.metafile.inputs).map((file) => relative(root, resolve(root, file)));
  expect(startupInputs).not.toContain('src/components/call/settingsPopup.tsx');
  expect(startupInputs).not.toContain('src/components/call/callDeviceSettings.tsx');
  expect(startupInputs).not.toContain('src/components/call/popup.tsx');
  expect(startupInputs).not.toContain('src/lib/calls/callsControllerImpl.ts');
  expect(startupInputs).not.toContain('src/lib/calls/callInstance.ts');
  expect(startupInputs).not.toContain('src/lib/calls/applyDeviceToActiveCall.ts');
  expect(startupInputs).not.toContain('src/lib/calls/conferenceInviteError.ts');
  expect(startupInputs).not.toContain('src/lib/calls/groupCallsControllerImpl.ts');
  expect(startupInputs).not.toContain('src/lib/calls/groupCallInstance.ts');
  expect(startupInputs).not.toContain('src/lib/calls/groupCallConnectionInstance.ts');
  expect(startupInputs).not.toContain('src/lib/calls/conferenceInvitesControllerImpl.ts');
  expect(startupInputs).not.toContain('src/lib/calls/noiseSuppression/noiseSuppression.ts');
  expect(startupInputs).not.toContain('src/components/topbarCallImpl.tsx');
});
