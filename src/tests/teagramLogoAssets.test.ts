import {createHash} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';

const telegramLogoHashes: Record<string, string> = {
  'logo.svg': '99af9dbb97466c5aee7f24d195945670173a53674c6b0c54145b85cfa4de2f9a',
  'logo_512.png': 'fca7b065e3ec334e6079df22d6d9ff995de72ffa8f22624fefcd0f80b30f9168',
  'logo_filled.svg': 'f85f2b6f6742602656fecf24cc7db86c688d80d156603812043da8b1dc6f9ac6',
  'logo_filled_rounded.png': '8ab1180b4a61c62cff09a758560a0de4dcbc0e1f5ba9964b38d06b8c7d8dbc56',
  'logo_padded.svg': 'eeb79b0ae5da35d3433de6edeec3a0e3cce9c24f517dbad26ed97e852666c8f4',
  'logo_plain.svg': '9965ccf211b32e0b65422e36104457981488eda7846a159e8194bead08efebd7'
};

// Telegram's pictures that Teagram replaced under the same name.
const replacedTelegramHashes: Record<string, string> = {
  'apple-touch-icon-precomposed.png': '565ea1384a3192a5157aaf7778e611b43ffbee16c48eafb1fc125ab7447f5860',
  'mstile-70x70.png': '1c0d3d1571e91eceebd4441fcfb4e3b2643cc5cd01fbbba95d80ee56f3fccf4a',
  'mstile-144x144.png': '38f3f7b80b5b511de76b9d1b3f18803e532eb896081acf2ab96e581d1df219e7',
  'mstile-150x150.png': '38293e121dc13c201f737fcfdb004f9edc8234f257373bb61f32844299bc7523',
  'mstile-310x150.png': '4b7b6fd06c7d9331a5b6a97857a1577cee15dcd18535d120bb3f98b7bbed8714',
  'mstile-310x310.png': 'c711dbfec7bbab5b812b3ff36a18d41ab9a492739d93ba950cfcdfc3e212ff0e'
};

const removedTelegramFiles = [
  'screenshot.jpg',
  'favicon_unread.ico',
  'safari-pinned-tab.svg',
  'masked.svg',
  'masked copy.svg'
];

const telegramPlanePathPrefix = 'M80,0 C124.18278,0 160,35.81722';

describe('Teagram logo assets', () => {
  it.each(['index.html', 'public/index.html'])('removes the Telegram logo sprite from %s', (path) => {
    const html = readFileSync(path, 'utf8');

    expect(html).not.toContain('id="logo"');
    expect(html).not.toContain(telegramPlanePathPrefix);
  });

  it.each(Object.entries(telegramLogoHashes))('does not restore the Telegram original for %s', (filename, originalHash) => {
    const image = readFileSync(`public/assets/img/${filename}`);
    const hash = createHash('sha256').update(image).digest('hex');

    expect(hash).not.toBe(originalHash);
  });

  it.each(Object.entries(replacedTelegramHashes))('does not restore the Telegram original for %s', (filename, originalHash) => {
    const image = readFileSync(`public/assets/img/${filename}`);
    const hash = createHash('sha256').update(image).digest('hex');

    expect(hash).not.toBe(originalHash);
  });

  it('serves the T tile as the precomposed touch icon', () => {
    const precomposed = readFileSync('public/assets/img/apple-touch-icon-precomposed.png');

    expect(precomposed.equals(readFileSync('public/assets/img/apple-touch-icon.png'))).toBe(true);
  });

  it.each([
    ['mstile-70x70.png', 128, 128],
    ['mstile-144x144.png', 144, 144],
    ['mstile-150x150.png', 270, 270],
    ['mstile-310x150.png', 558, 270],
    ['mstile-310x310.png', 558, 558]
  ])('preserves the dimensions of %s', (filename, width, height) => {
    const image = readFileSync(`public/assets/img/${filename}`);

    expect(image.readUInt32BE(16)).toBe(width);
    expect(image.readUInt32BE(20)).toBe(height);
  });

  it.each(removedTelegramFiles)('does not bring back %s', (filename) => {
    expect(existsSync(`public/assets/img/${filename}`)).toBe(false);
  });

  it.each(['site.webmanifest', 'site_apple.webmanifest'])('offers no install picture in %s', (filename) => {
    const manifest = JSON.parse(readFileSync(`public/${filename}`, 'utf8'));

    expect(manifest).not.toHaveProperty('screenshots');
  });

  it.each([
    ['index.html', '<meta name="msapplication-TileColor" content="#0E8A63">'],
    ['public/index.html', '<meta name="msapplication-TileColor" content="#0E8A63">'],
    ['public/browserconfig.xml', '<TileColor>#0E8A63</TileColor>']
  ])('sets the Windows tile colour in %s', (path, tag) => {
    const source = readFileSync(path, 'utf8');

    expect(source).toContain(tag);
  });

  it('gives the link preview the Teagram Web address', () => {
    const config = readFileSync('vite.config.ts', 'utf8');

    expect(config).toContain('url: \'https://web.teagram.io/\'');
    expect(config).toContain('origin: \'https://web.teagram.io/\'');
    expect(readFileSync('public/index.html', 'utf8')).not.toMatch(/(?:og|twitter):url" content="https:\/\/web\.telegram\.org/);
  });

  it.each(['logo_512.png', 'logo_filled_rounded.png'])('preserves the 512px dimensions of %s', (filename) => {
    const image = readFileSync(`public/assets/img/${filename}`);

    expect(image.readUInt32BE(16)).toBe(512);
    expect(image.readUInt32BE(20)).toBe(512);
  });

  it.each(['logo.svg', 'logo_filled.svg'])('keeps the primary SVG tile filling its viewBox in %s', (filename) => {
    const svg = readFileSync(`public/assets/img/${filename}`, 'utf8');

    expect(svg).toContain('width="160" height="160"');
    expect(svg).toContain('viewBox="0 0 1024 1024"');
    expect(svg).toContain('<rect width="1024" height="1024" rx="228" fill="url(#bg)"/>');
  });
});
