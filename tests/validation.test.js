import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isPositiveIntegerString,
  isValidTokenSymbol,
  validateMetadataUri,
} from '../src/lib/validation.js';

test('metadata URI accepts HTTPS, IPFS and Arweave identifiers', () => {
  assert.equal(validateMetadataUri('https://example.com/token.json'), 'https://example.com/token.json');
  assert.equal(validateMetadataUri('  ipfs://bafybeigdyrzt  '), 'ipfs://bafybeigdyrzt');
  assert.equal(validateMetadataUri('ar://abc123'), 'ar://abc123');
});

test('metadata URI rejects whitespace anywhere inside the value', () => {
  assert.throws(() => validateMetadataUri('https://example.com/my token.json'), /without whitespace/);
  assert.throws(() => validateMetadataUri('ipfs://bafy\tcid'), /without whitespace/);
  assert.throws(() => validateMetadataUri('ipfs://bafy\ncid'), /without whitespace/);
});

test('metadata URI rejects empty, unsupported, credentialed and oversized values', () => {
  assert.throws(() => validateMetadataUri(''), /valid HTTPS URL/);
  assert.throws(() => validateMetadataUri('http://example.com/x.json'), /valid HTTPS URL/);
  assert.throws(() => validateMetadataUri('javascript:alert(1)'), /valid HTTPS URL/);
  assert.throws(() => validateMetadataUri('https://user:pass@example.com/x.json'), /valid HTTPS URL/);
  assert.throws(() => validateMetadataUri('ipfs://'), /valid HTTPS URL/);
  assert.throws(() => validateMetadataUri('ar://?x=1'), /valid HTTPS URL/);
  assert.throws(() => validateMetadataUri('https://example.com/' + 'a'.repeat(2100)), /2048/);
});

test('positive integer strings accept token IDs and reject everything else', () => {
  for (const ok of ['1', '9', '10', '4021', '123456789012345678901234567890']) {
    assert.equal(isPositiveIntegerString(ok), true, ok);
  }
  for (const bad of ['', '0', '01', '-1', '1.5', '1e3', ' 1', '1 ', 'abc', null, undefined]) {
    assert.equal(isPositiveIntegerString(bad), false, String(bad));
  }
});

test('token symbols are 2-12 letters or digits', () => {
  assert.equal(isValidTokenSymbol('BLUE'), true);
  assert.equal(isValidTokenSymbol('a1'), true);
  assert.equal(isValidTokenSymbol('A'), false);
  assert.equal(isValidTokenSymbol('TOOLONGSYMBOL1'), false);
  assert.equal(isValidTokenSymbol('BL UE'), false);
  assert.equal(isValidTokenSymbol('BL-UE'), false);
});
