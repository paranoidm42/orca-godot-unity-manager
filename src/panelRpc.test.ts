import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const core = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'panel', 'gb-core.js'), 'utf8');

function makeEnv() {
  let now = 100000;
  let nextId = 1;
  const timers: Array<{ id: number; at: number; fn: () => void; interval: number | null }> = [];
  const bar = {
    textContent: '',
    attrs: { hidden: '' } as Record<string, string>,
    removeAttribute(k: string) { delete this.attrs[k]; },
    setAttribute(k: string, v: string) { this.attrs[k] = v; }
  };
  const documentHandlers: Record<string, Function> = {};
  const sandbox: any = {
    console,
    Date: { now: () => now },
    setTimeout: (fn: () => void, ms = 0) => { const id = nextId++; timers.push({ id, at: now + ms, fn, interval: null }); return id; },
    clearTimeout: (id: number) => { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); },
    setInterval: (fn: () => void, ms = 0) => { const id = nextId++; timers.push({ id, at: now + ms, fn, interval: ms }); return id; },
    clearInterval: (id: number) => { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); },
    requestAnimationFrame: (fn: () => void) => fn(),
    document: {
      getElementById: (id: string) => (id === 'gb-activity' ? bar : null),
      addEventListener: (type: string, fn: Function) => { documentHandlers[type] = fn; }
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(core, sandbox);
  const advance = (ms: number) => {
    const target = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const t = timers[0];
      if (!t || t.at > target) break;
      now = t.at;
      if (t.interval != null) t.at = now + t.interval; else timers.shift();
      t.fn();
    }
    now = target;
  };
  const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  return { GB: sandbox.GB, sandbox, bar, advance, flush, now: () => now, documentHandlers };
}

test('rpc defaults timeoutMs to 120000 and keeps an explicit timeout', async () => {
  const { GB, sandbox } = makeEnv();
  const seen: any[] = [];
  sandbox.orca = { plugin: { request: (name: string, input: any, opts: any) => { seen.push([name, opts]); return Promise.resolve(name); } } };
  await GB.rpc('a.b');
  await GB.rpc('c.d', {}, 5000);
  assert.equal(seen[0][0], 'a.b');
  assert.equal(seen[0][1].timeoutMs, 120000);
  assert.equal(seen[1][0], 'c.d');
  assert.equal(seen[1][1].timeoutMs, 5000);
});

test('rpc retries rate_limited after retryAfterMs, else 1000ms, max 4 retries', async () => {
  const { GB, sandbox, advance, flush } = makeEnv();
  let calls = 0;
  sandbox.orca = { plugin: { request: () => {
    calls++;
    if (calls <= 2) return Promise.reject(Object.assign(new Error('slow down'), { code: 'rate_limited', retryAfterMs: 2500 }));
    return Promise.resolve('ok');
  } } };
  const p = GB.rpc('x.y');
  await flush();
  assert.equal(calls, 1);
  advance(2499); await flush();
  assert.equal(calls, 1);
  advance(1); await flush();
  assert.equal(calls, 2);
  advance(2500); await flush();
  assert.equal(await p, 'ok');
  assert.equal(calls, 3);

  let calls2 = 0;
  sandbox.orca.plugin.request = () => { calls2++; return Promise.reject(Object.assign(new Error('rl'), { code: 'rate_limited' })); };
  const p2 = GB.rpc('x.z');
  const rejection = assert.rejects(p2);
  for (let i = 0; i < 4; i++) { await flush(); advance(1000); }
  await flush();
  await rejection;
  assert.equal(calls2, 5);
});

test('activity bar: click-attributed call shows after 300ms, ticks seconds, chain inherits', async () => {
  const { GB, sandbox, bar, advance, flush } = makeEnv();
  let resolveReq: (v: any) => void = () => {};
  sandbox.orca = { plugin: { request: () => new Promise(r => { resolveReq = r; }) } };

  GB.noteButtonClick('Run game');
  const p = GB.rpc('game.run');
  assert.equal(GB.activityInfo().visible, false);
  advance(300); await flush();
  assert.equal(bar.attrs.hidden, undefined);
  assert.equal(bar.textContent, 'Working: Run game · 0s');
  advance(2700); await flush();
  assert.equal(bar.textContent, 'Working: Run game · 3s');
  resolveReq('done');
  await p;
  assert.equal(bar.attrs.hidden, '');

  // Next call started within 100ms of the previous settling belongs to same button/chain.
  const p2 = GB.rpc('game.processes');
  advance(400); await flush();
  assert.equal(GB.activityInfo().label, 'Run game');
  assert.match(bar.textContent, /^Working: Run game · \d+s$/);
  resolveReq('done2');
  await p2;
});

test('activity bar: background polling (no recent click or chain) never shows', async () => {
  const { GB, sandbox, bar, advance, flush } = makeEnv();
  let resolveReq: (v: any) => void = () => {};
  sandbox.orca = { plugin: { request: () => new Promise(r => { resolveReq = r; }) } };
  GB.noteButtonClick('Run game');
  advance(5000);
  const p = GB.rpc('game.processes');
  advance(5000); await flush();
  assert.equal(GB.activityInfo().visible, false);
  assert.equal(bar.attrs.hidden, '');
  resolveReq('ok');
  await p;
});
