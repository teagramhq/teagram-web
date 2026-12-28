// @vitest-environment node
import {createHash, createPublicKey, generateKeyPairSync} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {afterAll, describe, expect, it} from 'vitest';
import {auditOwnServerKeys, ownServerKeysDefinition, readOwnServerKeys} from './private-artifact.mjs';

const directories = [];
const spkiDigest = (pem) => createHash('sha256').update(createPublicKey(pem).export({type: 'spki', format: 'der'})).digest('hex');
const testKey = readFileSync(resolve('scripts/fixtures/private-mtproto-public.pem'), 'utf8');

function repositoryWith(files) {
  const root = mkdtempSync(join(tmpdir(), 'own-server-keys-'));
  directories.push(root);
  mkdirSync(join(root, 'ci'));
  for(const [name, pem] of Object.entries(files)) writeFileSync(join(root, 'ci', name), pem);
  return root;
}

const bundle = (...keys) => [`const keys="teagram-own-server-keys:${keys.join(',')}".split(":")[1];`];
const publicKey = () => generateKeyPairSync('rsa', {modulusLength: 2048}).publicKey.export({type: 'spki', format: 'pem'});

const current = publicKey();
const next = publicKey();
// a release outside a key change carries one key, a release during one carries two
const releases = [
  ['one key', {'private-mtproto-server-public.pem': current}, [spkiDigest(current)]],
  ['two keys', {'private-mtproto-server-public.pem': current, 'private-mtproto-server-public.next.pem': next},
    [spkiDigest(current), spkiDigest(next)]]
];

afterAll(() => directories.forEach((directory) => rmSync(directory, {recursive: true, force: true})));

describe('own server keys', () => {
  it('lists every reviewed key file of this repository', () => {
    const files = ['private-mtproto-server-public.pem', 'private-mtproto-server-public.next.pem']
    .map((name) => resolve('ci', name)).filter((file) => existsSync(file));
    const keys = files.map((file) => spkiDigest(readFileSync(file, 'utf8')));

    expect(readOwnServerKeys(resolve('.'))).toEqual(keys);
    expect(() => auditOwnServerKeys(bundle(...keys), resolve('.'))).not.toThrow();
    expect(ownServerKeysDefinition(['aa', 'bb'])).toBe('teagram-own-server-keys:aa,bb');
  });

  it('refuses a key file that holds private material or is missing', () => {
    const {privateKey} = generateKeyPairSync('rsa', {modulusLength: 2048});
    const root = repositoryWith({'private-mtproto-server-public.pem': privateKey.export({type: 'pkcs8', format: 'pem'})});
    expect(() => readOwnServerKeys(root)).toThrow(/private key/i);
    expect(() => readOwnServerKeys(repositoryWith({}))).toThrow();
  });

  it.each([
    'private-mtproto-server-public.pem',
    'private-mtproto-server-public.next.pem'
  ])('names %s when it holds no key', (name) => {
    const root = repositoryWith({'private-mtproto-server-public.pem': current, [name]: 'not a key'});
    expect(() => readOwnServerKeys(root)).toThrow(name);
  });

  describe.each(releases)('a release with %s', (_name, files, keys) => {
    const root = () => repositoryWith(files);

    it('carries exactly the reviewed list', () => {
      expect(readOwnServerKeys(root())).toEqual(keys);
      expect(() => auditOwnServerKeys(bundle(...keys), root())).not.toThrow();
      expect(() => auditOwnServerKeys(bundle(...[...keys].reverse()), root())).not.toThrow();
    });

    it.each([
      ['no list', ['const client = 1;']],
      ['a missing key', bundle(...keys.slice(1))],
      ['an extra key', bundle(...keys, 'a'.repeat(64))],
      ['a test key', bundle(spkiDigest(testKey))],
      ['a second, different list', [...bundle(...keys), ...bundle(spkiDigest(testKey))]]
    ])('fails on %s', (_case, texts) => {
      expect(() => auditOwnServerKeys(texts, root())).toThrow(/own server key/i);
    });
  });
});
