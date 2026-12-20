import assert from 'node:assert/strict';
import { createHash, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('unpacked identity, native host registration and package version agree', () => {
  const manifest = JSON.parse(read('extension/manifest.json'));
  const key = Buffer.from(manifest.key, 'base64');
  assert.equal(createPublicKey({ key, format: 'der', type: 'spki' }).asymmetricKeyType, 'rsa');
  const id = createHash('sha256').update(key).digest('hex').slice(0, 32)
    .replace(/./g, digit => 'abcdefghijklmnop'[parseInt(digit, 16)]);
  assert.equal(read('Register-Host.ps1').match(/^\$extensionId = '([a-p]{32})'/m)?.[1], id);
  assert.equal(manifest.version, JSON.parse(read('package.json')).version);
});

test('the extension keeps its pinned ID', () => {
  const key = Buffer.from(JSON.parse(read('extension/manifest.json')).key, 'base64');
  const id = createHash('sha256').update(key).digest('hex').slice(0, 32)
    .replace(/./g, digit => 'abcdefghijklmnop'[parseInt(digit, 16)]);
  assert.equal(id, 'lhenimkiipbjidggiclmannedelekbgd');
});

test('every icon in the manifest is a PNG of its declared size', () => {
  const manifest = JSON.parse(read('extension/manifest.json'));
  const icons = [manifest.icons, manifest.action?.default_icon];
  assert.ok(icons.every(set => set && Object.keys(set).length), 'icons and action.default_icon are declared');
  for (const [size, path] of icons.flatMap(Object.entries)) {
    const png = readFileSync(new URL('../extension/' + path, import.meta.url));
    assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a', `${path} is a PNG`);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [Number(size), Number(size)], `${path} is ${size} px`);
  }
});
