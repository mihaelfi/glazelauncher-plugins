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
