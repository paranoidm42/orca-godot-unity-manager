import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGodotVersionItems, createGodotVersions, normalizeAddedGodots } from './godotVersions.ts';

function setup() {
  const store = new Map<string, unknown>();
  let defaultPath = 'C:\\Godot\\Godot_v4.2_console.exe';
  const dirs = new Set(['C:\\GodotNew']);
  const existing = new Set([
    'C:\\Godot\\Godot_v4.2_console.exe',
    'C:\\Tools\\Godot_v4.3_console.exe',
    'C:\\GodotNew\\Godot_v4.4_console.exe',
    'C:\\Tools\\other.txt',
  ]);
  const versions = createGodotVersions({
    storage: {
      async get(key) { return store.get(key) ?? null; },
      async set(key, value) { store.set(key, value); },
    },
    async detected() {
      return [{ path: 'C:\\Godot\\Godot_v4.2_console.exe', version: '4.2' }];
    },
    async defaultPath() { return defaultPath; },
    async setDefault(path) { defaultPath = path; },
    exists: (p) => existing.has(p) || dirs.has(p),
    isDirectory: (p) => dirs.has(p),
    async scanFolder(folder) {
      assert.equal(folder, 'C:\\GodotNew');
      return ['C:\\GodotNew\\Godot_v4.4_console.exe'];
    },
  });
  return { versions, store, getDefault: () => defaultPath };
}

test('items carry default and added flags', async () => {
  const { versions } = setup();
  const added = await versions.add('C:\\Tools\\Godot_v4.3_console.exe');
  assert.equal(added.ok, true);
  const items = await versions.list();
  const def = items.find((i) => i.path.endsWith('v4.2_console.exe'))!;
  const extra = items.find((i) => i.path.endsWith('v4.3_console.exe'))!;
  assert.deepEqual({ d: def.default, a: def.added, v: def.version }, { d: true, a: false, v: '4.2' });
  assert.deepEqual({ d: extra.default, a: extra.added, v: extra.version }, { d: false, a: true, v: '4.3' });
});

test('add accepts a folder and scans Godots inside', async () => {
  const { versions } = setup();
  const result = await versions.add('C:\\GodotNew');
  assert.equal(result.ok, true);
  assert.ok(result.items.some((i) => i.path === 'C:\\GodotNew\\Godot_v4.4_console.exe' && i.added));
});

test('add is idempotent, remove only drops added entries', async () => {
  const { versions } = setup();
  await versions.add('C:\\Tools\\Godot_v4.3_console.exe');
  const again = await versions.add('C:\\Tools\\Godot_v4.3_console.exe');
  assert.equal(again.ok, true);
  assert.equal(again.items.filter((i) => i.path === 'C:\\Tools\\Godot_v4.3_console.exe').length, 1);
  const noRemove = await versions.remove('C:\\Godot\\Godot_v4.2_console.exe');
  assert.equal(noRemove.ok, false);
  const removed = await versions.remove('C:\\Tools\\Godot_v4.3_console.exe');
  assert.equal(removed.ok, true);
  assert.equal((await versions.list()).some((i) => i.path === 'C:\\Tools\\Godot_v4.3_console.exe'), false);
});

test('setDefault writes the default and rejects missing paths', async () => {
  const { versions, getDefault } = setup();
  assert.equal((await versions.setDefault('C:\\Tools\\missing.exe')).ok, false);
  const result = await versions.setDefault('C:\\Tools\\Godot_v4.3_console.exe');
  assert.equal(result.ok, true);
  assert.equal(getDefault(), 'C:\\Tools\\Godot_v4.3_console.exe');
  assert.ok(result.items.find((i) => i.version === '4.3')?.default);
});

test('normalizeAddedGodots drops junk and duplicates', () => {
  assert.deepEqual(normalizeAddedGodots(['C:\\a.exe', ' c:\\A.exe ', 3, '']), ['C:\\a.exe']);
  assert.deepEqual(
    buildGodotVersionItems({ detected: [], added: ['/x/Godot_v4.1'], defaultPath: '/x/Godot_v4.1' }),
    [{ path: '/x/Godot_v4.1', version: '4.1', default: true, added: true }],
  );
});
