# Development

## Regenerating icons

`pnpm generate-icons` opens IcoMoon through Playwright. `pnpm install` does not install the Chromium browser binary, so install it once before regenerating icons:
```bash
pnpm exec playwright install chromium
pnpm generate-icons
```

## Debugging

Private deployment builds omit source maps. The only production build that emits them is the isolated CI source-map audit, whose temporary output is removed after the audit. Use `debug=1` for additional logging or `noSharedWorker=1` to disable the Shared Worker while debugging locally.

## Taking local storage snapshots
You can also take and load snapshots of the local storage and indexed DB using the `./snapshot-server` [mini-app](../snapshot-server/README.md). Check the `README.md` under this folder for more details.

## Preview all icons
You can see all the available svg icons by calling the `showIconLibrary()` global function in the browser's console.
