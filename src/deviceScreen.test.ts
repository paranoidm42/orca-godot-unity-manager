import test from 'node:test';
import assert from 'node:assert/strict';
import { isSerial } from './deviceScreen.ts';

test('isSerial accepts valid serials', () => {
  assert.equal(isSerial('127.0.0.1:16000'), true);
  assert.equal(isSerial('ABC123'), true);
});

test('isSerial rejects invalid serials', () => {
  assert.equal(isSerial('-s'), false);
  assert.equal(isSerial(''), false);
  assert.equal(isSerial('a b'), false);
  assert.equal(isSerial(5), false);
  assert.equal(isSerial('x;rm'), false);
});
