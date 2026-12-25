<p align="center">
  <img src="https://raw.githubusercontent.com/teagramhq/.github/main/assets/brand/png/t-primary-256.png" width="128" height="128" alt="Teagram logo">
</p>

<h1 align="center">Teagram Web</h1>

<p align="center">The web client for Teagram, self-hosted messaging that speaks the Telegram protocol.</p>

<p align="center">
  <a href="https://teagram.io">teagram.io</a> ·
  <a href="https://web.teagram.io">Open Teagram Web</a> ·
  <a href="https://github.com/teagramhq/teagram-server">Server</a> ·
  <a href="https://github.com/teagramhq/teagram-web">Web client</a> ·
  <a href="https://github.com/teagramhq/teagram-desktop">Mac app</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/teagram-windows-dark.png">
    <img src="docs/assets/teagram-windows-light.png" width="830" alt="Teagram for Mac and Teagram Web side by side, both showing the group chat Tea club.">
  </picture>
</p>

## Status

Teagram is in early development. Expect breaking changes, and don't rely on it for anything important yet.

Voice and video calls and stories are not supported.

## Get started

- [Open Teagram Web](https://web.teagram.io) in your browser. A new account there needs an invite.
- [Run your own server](https://github.com/teagramhq/teagram-server/blob/main/docs/self-hosting.md), then [build the client for it](#build).

## Features

- Sign-in with a username and password, no phone number. Phone and QR sign-in are not supported.
- Private chats, groups and channels, with reactions, polls, folders and search.
- Photos, files, stickers and custom emoji.

## Build

You need Git, curl, OpenSSL, the Node.js and pnpm versions named in [package.json](package.json), and a Teagram server reachable over HTTPS.

```bash
git clone https://github.com/teagramhq/teagram-web.git
cd teagram-web
pnpm install
```

`pnpm start` without a target runs upstream's client against Telegram's servers, not yours. To use your server, set all three target settings:

| Setting | Value |
|---|---|
| `MTPROTO_TARGET_MODE` | `private` |
| `MTPROTO_PRIVATE_ENDPOINT` | The server's WebSocket address, such as `wss://server.example.net/apiws` |
| `MTPROTO_PRIVATE_RSA_PUBLIC_KEY_FILE` | A PEM file with the server's public key |

The key file holds exactly one 2048-bit RSA public key with exponent 65537, as `PUBLIC KEY` or `RSA PUBLIC KEY`, and no private key material. A Teagram server publishes its key, so you can create the file from it. Replace `server.example.net` with your server's name here and below:

```bash
curl -fsS https://server.example.net/.well-known/teagramd/client |
  node -p 'JSON.parse(require("fs").readFileSync(0)).mtproto.rsa_spki' |
  base64 -d | openssl pkey -pubin -inform DER -out server-public.pem
```

### Run it in the browser

Add `http://localhost:8080` to the server's `TG_WEBSOCKET_ALLOWED_ORIGINS` and restart the server. Then start the client:

```bash
MTPROTO_TARGET_MODE=private \
MTPROTO_PRIVATE_ENDPOINT=wss://server.example.net/apiws \
MTPROTO_PRIVATE_RSA_PUBLIC_KEY_FILE=server-public.pem \
pnpm start
```

Open http://localhost:8080.

### Build it for your server

```bash
MTPROTO_TARGET_MODE=private \
MTPROTO_PRIVATE_ENDPOINT=wss://server.example.net/apiws \
MTPROTO_PRIVATE_RSA_PUBLIC_KEY_FILE=server-public.pem \
pnpm exec vite build --outDir dist-private
```

Serve `dist-private/` over HTTPS and add that address's origin to `TG_WEBSOCKET_ALLOWED_ORIGINS`. The server and key are fixed at build time: to change either, build again.

## Documentation

| Document | Contents |
|---|---|
| [Private builds](docs/private-build.md) | What a build for your server checks and contains, and how to create an account on it |
| [Development](docs/development.md) | Icons, debugging options, storage snapshots and the icon preview |
| [Storage snapshots](snapshot-server/README.md) | The `snapshot-server` mini-app |
| [Self-hosting a server](https://github.com/teagramhq/teagram-server/blob/main/docs/self-hosting.md) | Running Teagram Server on your own host |

To see every icon, call `showIconLibrary()` in the browser console. Report bugs in the [issue tracker](https://github.com/teagramhq/teagram-web/issues).

## License

Teagram Web is based on [Telegram Web K](https://github.com/morethanwords/tweb). The source code is licensed under [GPL-3.0](LICENSE).

### Bundled dependencies

* [BigInteger.js](https://github.com/peterolson/BigInteger.js) ([Unlicense](https://github.com/peterolson/BigInteger.js/blob/master/LICENSE))
* [fflate](https://github.com/101arrowz/fflate) ([MIT License](https://github.com/101arrowz/fflate/blob/master/LICENSE))
* [cryptography](https://github.com/spalt08/cryptography) ([Apache License 2.0](https://github.com/spalt08/cryptography/blob/master/LICENSE))
* [emoji-data](https://github.com/iamcal/emoji-data) ([MIT License](https://github.com/iamcal/emoji-data/blob/master/LICENSE))
* [emoji-test-regex-pattern](https://github.com/mathiasbynens/emoji-test-regex-pattern) ([MIT License](https://github.com/mathiasbynens/emoji-test-regex-pattern/blob/main/LICENSE))
* [tlottie](https://github.com/dkaraush/tlottie) (MIT License)
* [fast-png](https://github.com/image-js/fast-png) ([MIT License](https://github.com/image-js/fast-png/blob/master/LICENSE))
* [opus-recorder](https://github.com/chris-rudmin/opus-recorder) ([BSD License](https://github.com/chris-rudmin/opus-recorder/blob/master/LICENSE.md))
* [Prism](https://github.com/PrismJS/prism) ([MIT License](https://github.com/PrismJS/prism/blob/master/LICENSE))
* [Solid](https://github.com/solidjs/solid) ([MIT License](https://github.com/solidjs/solid/blob/main/LICENSE))
* [TinyLD](https://github.com/komodojp/tinyld) ([MIT License](https://github.com/komodojp/tinyld/blob/develop/license))
* [libwebp.js](https://libwebpjs.hohenlimburg.org/)
* fastBlur
* [Mediabunny](https://github.com/Vanilagy/mediabunny) ([Mozilla Public License 2.0](https://github.com/Vanilagy/mediabunny/blob/main/LICENSE))
* [Temml](https://github.com/ronkok/Temml) ([MIT License](https://github.com/ronkok/Temml/blob/main/LICENSE))

## Not affiliated with Telegram

Teagram is an independent project. It is not affiliated with, endorsed by or connected to Telegram. "Telegram" is a trademark of its owner, used here only to describe protocol compatibility.
