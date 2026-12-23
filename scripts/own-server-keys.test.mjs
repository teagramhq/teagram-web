// @vitest-environment node
import {createHash, createPublicKey, generateKeyPairSync} from 'node:crypto';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {afterAll, describe, expect, it} from 'vitest';
import {auditOwnServerKeys, ownServerKeysDefinition, readOwnServerKeys} from './private-artifact.mjs';

const directories = [];
const spkiDigest = (pem) => createHash('sha256').update(createPublicKey(pem).export({type: 'spki', format: 'der'})).digest('hex');
const reviewed = readFileSync(resolve('ci/private-mtproto-server-public.pem'), 'utf8');
const testKey = readFileSync(resolve('scripts/fixtures/private-mtproto-public.pem'), 'utf8');

function repositoryWith(files) {
  const root = mkdtempSync(join(tmpdir(), 'own-server-keys-'));
  directories.push(root);
  mkdirSync(join(root, 'ci'));
  for(const [name, pem] of Object.entries(files)) writeFileSync(join(root, 'ci', name), pem);
  return root;
}

const bundle = (...keys) => [`const keys="teagram-own-server-keys:${keys.join(',')}".split(":")[1];`];

afterAll(() => directories.forEach((directory) => rmSync(directory, {recursive: true, force: true})));

describe('own server keys', () => {
  it('lists the full SPKI SHA-256 of the reviewed key file', () => {
    expect(readOwnServerKeys(resolve('.'))).toEqual([spkiDigest(reviewed)]);
    expect(readOwnServerKeys(resolve('.'))).toEqual(['ebf25260f683c17651fcbe97cad9f93182fbb498e47ae06a34da62e26c18146c']);
    expect(ownServerKeysDefinition(['aa', 'bb'])).toBe('teagram-own-server-keys:aa,bb');
  });

  it('adds the next key while a change is running', () => {
    const next = generateKeyPairSync('rsa', {modulusLength: 2048}).publicKey.export({type: 'spki', format: 'pem'});
    const root = repositoryWith({'private-mtproto-server-public.pem': reviewed, 'private-mtproto-server-public.next.pem': next});
    expect(readOwnServerKeys(root)).toEqual([spkiDigest(reviewed), spkiDigest(next)]);
  });

  it('refuses a key file that holds private material or is missing', () => {
    const {privateKey} = generateKeyPairSync('rsa', {modulusLength: 2048});
    const root = repositoryWith({'private-mtproto-server-public.pem': privateKey.export({type: 'pkcs8', format: 'pem'})});
    expect(() => readOwnServerKeys(root)).toThrow(/private key/i);
    expect(() => readOwnServerKeys(repositoryWith({}))).toThrow();
  });

  it('passes a build carrying exactly the reviewed list', () => {
    expect(() => auditOwnServerKeys(bundle(spkiDigest(reviewed)), resolve('.'))).not.toThrow();
  });

  it.each([
    ['no list', ['const client = 1;']],
    ['a missing key', bundle()],
    ['an extra key', bundle(spkiDigest(reviewed), 'a'.repeat(64))],
    ['a test key', bundle(spkiDigest(testKey))],
    ['a second, different list', [...bundle(spkiDigest(reviewed)), ...bundle(spkiDigest(testKey))]]
  ])('fails on %s', (_name, texts) => {
    expect(() => auditOwnServerKeys(texts, resolve('.'))).toThrow(/own server key/i);
  });
});
