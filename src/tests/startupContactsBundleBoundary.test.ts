// @vitest-environment node
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import {relative, resolve} from 'node:path';

const root = resolve(__dirname, '../..');
const contactsTab = readFileSync(resolve(root, 'src/components/sidebarLeft/tabs/contacts.tsx'), 'utf8');

test('sorting does not load the rich contacts list on hover or focus', () => {
  expect(contactsTab).not.toMatch(/sortButton\.addEventListener\('(pointerenter|focusin)'/);
  expect(contactsTab).toMatch(/attachClickEvent\(sortButton,[\s\S]*?setEnhanced\(true\)/);
});

test('contacts tab stays in the chat-list startup bundle', async() => {
  const result = await build({
    absWorkingDir: root,
    entryPoints: ['src/lib/appDialogsManager.ts'],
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
      name: 'startup-contacts-bundle-boundary',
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

  expect(startupInputs).toContain('src/components/sidebarLeft/tabs/contacts.tsx');
  expect(startupInputs).not.toContain('src/components/sidebarLeft/tabs/contactsFeatureList.tsx');
  expect(startupInputs).not.toContain('src/components/sidebarLeft/contactsList.tsx');
  expect(startupInputs).not.toContain('src/components/contactsSelection.ts');
});
