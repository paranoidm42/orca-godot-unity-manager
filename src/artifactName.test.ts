import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { artifactFileName, resolveOutputDir } from './artifactName.ts';

const root = path.resolve('proj');

test('artifactFileName example 1', () => {
  assert.equal(
    artifactFileName('Beep & Drop', '0.9.5', '14', 'aab'),
    'Beep-Drop-v0.9.5-b14.aab'
  );
});

test('artifactFileName example 2', () => {
  assert.equal(artifactFileName('', '', '', 'apk'), 'game.apk');
});

test('artifactFileName example 3', () => {
  assert.equal(
    artifactFileName('Game', '1.0', '', 'apk'),
    'Game-v1.0.apk'
  );
});

test('resolveOutputDir empty dir defaults', () => {
  assert.equal(resolveOutputDir(root, ''), path.join(root, 'build'));
  assert.equal(resolveOutputDir(root, '   '), path.join(root, 'build'));
});

test('resolveOutputDir absolute dir', () => {
  const abs = path.resolve('some', 'abs');
  assert.equal(resolveOutputDir(root, abs), abs);
});

test('resolveOutputDir relative dir', () => {
  assert.equal(
    resolveOutputDir(root, 'out/x'),
    path.join(root, 'out/x')
  );
});

test('resolveOutputDir rejects ..', () => {
  assert.equal(resolveOutputDir(root, '../x'), null);
  assert.equal(resolveOutputDir(root, 'a/../b'), null);
});

test('resolveOutputDir rejects NUL in absolute path', () => {
  const abs = path.resolve('some', 'abs') + '\0';
  assert.equal(resolveOutputDir(root, abs), null);
});
