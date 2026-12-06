// @vitest-environment node
import {resolve, relative} from 'node:path';
import {build} from 'esbuild';

const root = resolve(__dirname, '../..');

test('editor and sticker-only folder-icon modules stay out of the chat-list startup bundle', async() => {
  const result = await build({
    absWorkingDir: root,
    entryPoints: ['src/lib/appDialogsManager.ts', 'src/lib/appImManager.ts'],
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
      name: 'startup-bundle-boundary',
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

  const editorImports = Object.entries(result.metafile.inputs).flatMap(([file, input]) => (
    input.imports
      .filter(({kind, path}) => kind === 'import-statement' && (/^@tiptap\//.test(path) || /^prosemirror/.test(path)))
      .map(({path}) => `${relative(root, resolve(root, file))} -> ${path}`)
  )).sort();

  expect(editorImports).toEqual([]);

  const startupInputs = Object.keys(result.metafile.inputs).map((file) => relative(root, resolve(root, file)));
  expect(startupInputs).not.toContain('src/components/emojiDocumentIcon.tsx');
});
