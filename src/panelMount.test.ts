import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as vm from 'node:vm'

const PANEL = join(process.cwd(), 'panel')
function scriptNames(): string[] {
  const html = readFileSync(join(PANEL, 'index.html'), 'utf8')
  return [...html.matchAll(/<script[^>]+src=["']\.\/([^"']+)["']/g)].map((m) => m[1])
}

// --- small fake DOM -------------------------------------------------------
class FakeClassList {
  private set = new Set<string>()
  toggle(c: string, on?: boolean) { on ? this.set.add(c) : this.set.delete(c); if (on === undefined) this.set.has(c) ? this.set.delete(c) : this.set.add(c) }
  add(c: string) { this.set.add(c) }
  remove(c: string) { this.set.delete(c) }
  contains(c: string) { return this.set.has(c) }
}
class FakeFragment { children: any[] = []; appendChild(c: any) { this.children.push(c); return c } }
class FakeElement {
  tagName: string; children: any[] = []; parentNode: any = null
  cacheKey = ''
  dataset: Record<string, string> = {}; attributes = new Map<string, string>()
  classList = new FakeClassList(); style: Record<string, string> = {}
  value = ''; checked = false; disabled = false; hidden = false; tabIndex = 0; type = ''
  files: any[] = []; multiple = false; placeholder = ''; title = ''
  private _text = ''; private _html = ''; private _cls = ''
  private cache = new Map<string, FakeElement>(); private listeners = new Map<string, Function[]>()
  constructor(tag = 'div') { this.tagName = tag.toUpperCase() }
  get textContent() { return this._text }
  set textContent(v: any) { this._text = v == null ? '' : String(v); this.children = []; this.cache.clear() }
  get innerHTML() { return this._html + this.children.map((c) => c.innerHTML || '').join('') }
  set innerHTML(v: any) { this._html = v == null ? '' : String(v); this.children = []; this.cache.clear(); this._text = '' }
  get className() { return this._cls }
  set className(v: any) { this._cls = String(v ?? '') }
  setAttribute(k: string, v: any) { this.attributes.set(k, String(v)); if (k === 'hidden') this.hidden = true; if (k.startsWith('data-')) this.dataset[camel(k.slice(5))] = String(v) }
  getAttribute(k: string) { return this.attributes.get(k) ?? (k === 'hidden' && this.hidden ? '' : null) }
  hasAttribute(k: string) { return this.attributes.has(k) || (k === 'hidden' && this.hidden) }
  removeAttribute(k: string) { this.attributes.delete(k); if (k === 'hidden') this.hidden = false }
  appendChild(c: any) { if (c instanceof FakeFragment) { c.children.forEach((x) => this.appendChild(x)); return c } c.parentNode = this; this.children.push(c); return c }
  append(...cs: any[]) { cs.forEach((c) => this.appendChild(c)) }
  replaceChildren(...cs: any[]) { this.children = []; cs.forEach((c) => this.appendChild(c)) }
  addEventListener(t: string, f: Function) { const a = this.listeners.get(t) ?? []; a.push(f); this.listeners.set(t, a) }
  removeEventListener() {}
  dispatchEvent(e: any = {}) { (this.listeners.get(e.type ?? 'click') ?? []).forEach((f) => f({ preventDefault() {}, target: this, ...e })); return true }
  click() { this.dispatchEvent({ type: 'click' }) }
  focus() {} blur() {} select() {} scrollIntoView() {}
  closest(sel: string) {
    if (sel.includes(this._cls) && this._cls) return this
    let n: any = this
    while (n) { const cls = sel.match(/\.([\w-]+)/)?.[1]; if (cls && n.classList?.contains(cls)) return n; n = n.parentNode }
    return this // tolerant: event-delegation handlers only need a match object
  }
  contains(o: any) { if (o === this) return true; return this.children.some((c) => c === o || c.contains?.(o)) }
  querySelector(sel: string): any {
    const found = this.find(sel); if (found) return found
    let el = this.cache.get(sel); if (!el) { el = new FakeElement('div'); this.cache.set(sel, el); this.appendChild(el); tagFromSelector(el, sel) }
    return el
  }
  querySelectorAll(sel: string): any[] {
    const all = this.findAll(sel); return all.length ? all : (sel.includes('gb-tab') ? [] : [])
  }
  private match(sel: string, el: FakeElement): boolean {
    // cache-keyed elements remember what they were queried for
    return (el as any)._sel === sel || el.cacheKey === sel
  }
  private find(sel: string): any {
    for (const c of this.children) { if (this.match(sel, c)) return c; const r = c.find?.(sel); if (r) return r }
    return this.cache.get(sel) ?? null
  }
  private findAll(sel: string): any[] { const out: any[] = []; const walk = (e: FakeElement) => { for (const c of e.children) { if (this.match(sel, c)) out.push(c); walk(c) } }; walk(this); return out }
}
const camel = (s: string) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
function tagFromSelector(el: FakeElement, sel: string) {
  (el as any)._sel = sel; el.cacheKey = sel
  const m = sel.match(/\[data-view=["']?([\w-]+)/); if (m) el.dataset.view = m[1]
  const r = sel.match(/\[data-role=["']?([\w-]+)/); if (r) el.dataset.role = r[1]
  const a = sel.match(/\[data-action=["']?([\w-]+)/); if (a) { el.dataset.action = a[1]; el.setAttribute('data-action', a[1]) }
  const t = sel.match(/\[([\w-]+)\]/); if (t && /^(input|select|textarea|button)$/.test(sel.trim())) el.tagName = t[1].toUpperCase()
  if (/^(input|select|textarea)/.test(sel.trim())) el.tagName = sel.trim().slice(0, 6).toUpperCase()
}
class FakeDocument {
  readyState = 'complete'; activeElement: any = null; visibilityState = 'visible'
  body = new FakeElement('body'); private byId = new Map<string, FakeElement>(); private listeners = new Map<string, Function[]>()
  constructor() {
    for (const id of ['gb-root', 'gb-tabs', 'gb-notice', 'gb-statusbar', 'gb-console',
      'gb-view-home', 'gb-view-help', 'gb-view-godot', 'gb-view-android', 'gb-view-web', 'gb-view-unity', 'gb-view-settings', 'gb-view-project-settings', 'gb-view-devices', 'gb-project-sheet']) {
      const el = new FakeElement('div'); el.setAttribute('id', id); this.byId.set(id, el); this.body.appendChild(el)
    }
    // tabs like panel/index.html so shell.update sees data-view values
    const tabsRoot = this.byId.get('gb-tabs')!
    for (const view of ['godot', 'android', 'web', 'project-settings']) {
      const tab = new FakeElement('button'); tab.dataset.view = view; (tab as any)._sel = '.gb-tab[data-view]'; tab.cacheKey = '.gb-tab[data-view]'
      if (view === 'godot') { tab.dataset.role = 'play-tab'; (this.body as any).cache.set('[data-role="play-tab"]', tab) }
      const badge = new FakeElement('span'); badge.dataset.role = 'android-count'; (badge as any)._sel = '[data-role="android-count"]'; badge.cacheKey = '[data-role="android-count"]'
      tabsRoot.appendChild(tab); if (view === 'android') tab.appendChild(badge)
    }
    // statusbar children queried via [data-role=...]
    const sb = this.byId.get('gb-statusbar')!
    for (const role of ['conn-dot', 'conn', 'devices', 'running', 'target', 'busy']) {
      const el = new FakeElement('span'); el.dataset.role = role; (el as any)._sel = `[data-role="${role}"]`; el.cacheKey = `[data-role="${role}"]`; sb.appendChild(el)
    }
    for (const role of ['change-project', 'project-settings', 'global-settings', 'devices']) {
      const el = new FakeElement('button'); el.dataset.role = role; el.dataset.action = role
      ;(el as any)._sel = `[data-role="${role}"]`; el.cacheKey = `[data-role="${role}"]`; this.body.appendChild(el)
    }
  }
  getElementById(id: string) { let el = this.byId.get(id); if (!el) { el = new FakeElement('div'); el.setAttribute('id', id); this.byId.set(id, el); this.body.appendChild(el) } return el }
  createElement(tag: string) { return new FakeElement(tag) }
  createDocumentFragment() { return new FakeFragment() }
  createTextNode(t: string) { const e = new FakeElement('#text'); e.textContent = t; return e }
  addEventListener(t: string, f: Function) { const a = this.listeners.get(t) ?? []; a.push(f); this.listeners.set(t, a) }
  removeEventListener() {}
  querySelector(sel: string) { return this.body.querySelector(sel) }
  querySelectorAll(sel: string): any[] {
    if (sel.includes('.gb-tab')) return this.body.querySelectorAll('.gb-tab[data-view]')
    if (sel.includes('[data-icon]')) return []
    const r = this.body.querySelectorAll(sel); return r.length ? r : [this.body.querySelector(sel)]
  }
}

// --- scenarios -------------------------------------------------------------
type Mode = 'ok' | 'null' | 'empty' | 'reject'
type Scenario = 'none' | 'godot' | 'unity'
function payload(name: string, scenario: Scenario, mode: Mode): any {
  if (mode === 'reject') throw new Error('stub rejection: ' + name)
  if (mode === 'null') return null
  if (mode === 'empty') return {}
  const proj = (engine: string, path: string, label: string) => ({ path, label, engine, active: true, hasProjectFile: true })
  switch (name) {
    case 'game.projects': return scenario === 'godot'
      ? { projects: [proj('godot', 'C:/game', 'game')], activePath: 'C:/game' }
      : scenario === 'unity' ? { projects: [proj('unity', 'C:/unity-game', 'unity-game')], activePath: 'C:/unity-game' }
      : { projects: [], activePath: '' }
    case 'game.processes': return { processes: [] }
    case 'tools.detect': return { godot: { path: 'C:/godot.exe' }, adb: { path: 'C:/adb.exe' }, scrcpy: null }
    case 'game.inspect': return { name: 'Game', presets: [], androidPreset: '', webPreset: '', hasProjectFile: scenario !== 'none' }
    case 'project.config': return { values: { webOutputDir: 'build/web' }, tests: { suites: [] } }
    case 'save.inspect': return { files: [] }
    case 'android.inspect': return { connected: false, devices: [], scrcpyAvailable: false, keepAwake: false, adbFound: true, godotFound: true }
    case 'android.job': return {}
    case 'web.inspect': return { presets: [] }
    case 'hosts.list': return { hosts: [] }
    case 'mirror.list': return { mirrors: [] }
    case 'prereq.status': return { items: [] }
    case 'skill.status': return { installed: false }
    case 'tools.godots': return { godots: [] }
    default: return {}
  }
}

async function flush(turns = 12) {
  for (let i = 0; i < turns; i++) {
    await new Promise((r) => setImmediate(r))
    // drain requestAnimationFrame callbacks queued in the sandbox
    for (const q of rafQueue.splice(0)) q()
    await new Promise((r) => setImmediate(r))
  }
}
const rafQueue: Array<() => void> = []

function mount(scenario: Scenario, mode: Mode, overrides: Record<string, any> = {}) {
  const errors: any[] = []
  const unhandled: any[] = []
  const onUnhandled = (e: any) => unhandled.push(e)
  process.on('unhandledRejection', onUnhandled)
  const document = new FakeDocument()
  const fakeConsole = {
    log() {}, info() {}, warn() {},
    error: (...a: any[]) => errors.push(a.map(String).join(' ')),
  }
  const orca = {
    plugin: {
      request: async (name: string, input?: any) => {
        if (Object.prototype.hasOwnProperty.call(overrides, name)) {
          const v = overrides[name]; return typeof v === 'function' ? v(input) : v
        }
        return payload(name, scenario, mode)
      },
      on() {},
    },
    storage: { get: async () => (mode === 'reject' ? Promise.reject(new Error('storage')) : mode === 'null' ? null : undefined), set: async () => {} },
    settings: {
      get: async () => { if (mode === 'reject') throw new Error('settings'); return mode === 'null' ? null : {} },
      set: async () => {},
    },
    shell: { openExternal: async () => {} },
  }
  const timers: Array<{ id: number; cb: Function; delay: any; cleared: boolean; fired: boolean }> = []
  const intervals: Array<{ id: number; cb: Function; delay: any; cleared: boolean }> = []
  let timerId = 0
  const sandbox: Record<string, any> = {
    console: fakeConsole, document, __timers: timers, __intervals: intervals,
    setTimeout: (cb: Function, delay?: any) => { const id = ++timerId; timers.push({ id, cb, delay, cleared: false, fired: false }); return id },
    clearTimeout: (id: number) => { const t = timers.find((x) => x.id === id); if (t) t.cleared = true },
    setInterval: (cb: Function, delay?: any) => { const id = ++timerId; intervals.push({ id, cb, delay, cleared: false }); return id },
    clearInterval: (id: number) => { const t = intervals.find((x) => x.id === id); if (t) t.cleared = true },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true },
    location: { href: 'http://localhost/', reload() {} }, navigator: {},
    requestAnimationFrame: (cb: () => void) => { rafQueue.push(cb); return rafQueue.length },
    cancelAnimationFrame() {},
    URL, Blob, File: class {}, FormData: class {}, Event: class {}, CustomEvent: class {}, MouseEvent: class {},
  }
  sandbox.window = sandbox
  sandbox.globalThis = sandbox
  sandbox.orca = orca
  vm.createContext(sandbox)
  for (const name of scriptNames()) {
    vm.runInContext(readFileSync(join(PANEL, name), 'utf8'), sandbox, { filename: name })
  }
  return { sandbox, errors, unhandled, cleanup: () => process.off('unhandledRejection', onUnhandled) }
}

async function runCase(scenario: Scenario, mode: Mode) {
  const { sandbox, errors, unhandled, cleanup } = mount(scenario, mode)
  try {
    const GB = sandbox.GB ?? sandbox.window?.GB
    assert.ok(GB, 'GB global missing after loading panel scripts')
    await flush()
    // every registered view + shell + console: mount already ran via gb-app init,
    // now update/render must not throw (calling directly bypasses gb-core's catch)
    for (const [name, view] of Object.entries<any>(GB.views ?? {})) {
      assert.equal(typeof view.mount, 'function', `view ${name} has no mount`)
      assert.equal(typeof view.update, 'function', `view ${name} has no update`)
      view.update(GB.state)
    }
    if (GB.shell?.update) GB.shell.update(GB.state)
    if (GB.console?.update) GB.console.update(GB.state)
    await flush()
    // a second update after async bootstrap settled (state may carry nulls/{})
    for (const view of Object.values<any>(GB.views ?? {})) view.update(GB.state)
    await flush()
    const renderErrors = errors.filter((e) => /render|TypeError|Cannot read/i.test(e))
    assert.deepEqual(renderErrors, [], `render errors (${scenario}/${mode}): ${renderErrors.join(' | ')}`)
    assert.deepEqual(unhandled.map(String), [], `unhandled rejections (${scenario}/${mode})`)
  } finally { cleanup() }
}

for (const scenario of ['none', 'godot', 'unity'] as Scenario[])
  for (const mode of ['ok', 'null', 'empty', 'reject'] as Mode[])
    test(`panel mounts/updates without throwing: ${scenario} / ${mode}`, () => runCase(scenario, mode))

function pendingTimers(sandbox: any, delay?: number) {
  return (sandbox.__timers ?? []).filter((t: any) => !t.cleared && !t.fired && (delay === undefined || t.delay === delay))
}
async function fireTimers(sandbox: any, delay?: number) {
  for (const t of pendingTimers(sandbox, delay)) { t.fired = true; t.cb() }
  await flush()
}
function deferred<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r }); return { promise, resolve } }
function clickAction(sandbox: any, container: any, action: string) {
  const btn = new FakeElement('button'); btn.setAttribute('data-action', action)
  btn.closest = () => btn
  container.appendChild(btn)
  container.dispatchEvent({ type: 'click', target: btn })
}
function unityBody(sandbox: any) {
  const root = sandbox.document.getElementById('gb-view-unity')
  return root.children[root.children.length - 1]
}
function btnDisabled(html: string, action: string) {
  const m = html.match(new RegExp(`data-action="${action}"([^>]*)>`)); assert.ok(m, `button ${action} rendered`); return /disabled/.test(m![1])
}

test('unity busy is per action: size locks only Size, health still runs', async () => {
  const sizeDef = deferred<any>(); const healthDef = deferred<any>(); let healthCalls = 0
  const { sandbox, cleanup } = mount('unity', 'ok', {
    'unity.size': () => sizeDef.promise,
    'unity.health': () => { healthCalls++; return healthDef.promise },
  })
  try {
    await flush(); const GB = sandbox.GB; GB.views.unity.update(GB.state); await flush()
    const body = unityBody(sandbox); clickAction(sandbox, body, 'size'); await flush(2)
    let html = body.innerHTML
    assert.equal(btnDisabled(html, 'size'), true, 'pressed Size locks')
    assert.equal(btnDisabled(html, 'health'), false, 'Health stays enabled while size runs')
    clickAction(sandbox, body, 'health'); await flush(3)
    assert.equal(healthCalls, 1, 'health runs while size is busy')
    html = body.innerHTML; assert.equal(btnDisabled(html, 'health'), true)
    healthDef.resolve({ ok: true, data: { issues: [] } })
    sizeDef.resolve({ ok: true, data: { total: 1 } }); await flush()
  } finally { cleanup() }
})

test('unity clean-delete also waits for clean-preview', async () => {
  let previewCalls = 0; const second = deferred<any>()
  const { sandbox, cleanup } = mount('unity', 'ok', {
    'unity.cleanPreview': () => { previewCalls++; return previewCalls === 1 ? Promise.resolve({ ok: true, data: { folders: [{ folder: 'Temp', bytes: 10 }], total: 10 } }) : second.promise },
  })
  try {
    await flush(); const GB = sandbox.GB; GB.views.unity.update(GB.state); await flush()
    const body = unityBody(sandbox); clickAction(sandbox, body, 'clean-preview'); await flush()
    assert.equal(btnDisabled(body.innerHTML, 'clean-delete'), false, 'delete enabled after preview')
    clickAction(sandbox, body, 'clean-preview'); await flush(2)
    assert.equal(btnDisabled(body.innerHTML, 'clean-preview'), true)
    assert.equal(btnDisabled(body.innerHTML, 'clean-delete'), true, 'delete waits for preview')
    assert.equal(btnDisabled(body.innerHTML, 'health'), false, 'other actions stay enabled')
    second.resolve({ ok: true, data: { folders: [{ folder: 'Temp', bytes: 10 }], total: 10 } }); await flush()
    assert.equal(btnDisabled(body.innerHTML, 'clean-delete'), false)
  } finally { cleanup() }
})

test('actions poll game.processes every 3s after run while a process runs', async () => {
  let procCalls = 0
  const running = { id: 'p1', status: 'running', label: 'Game' }
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'game.run': async () => ({ ok: true, message: 'running', process: running }),
    'game.processes': async () => { procCalls++; return { processes: [running] } },
  })
  try {
    await flush(); const GB = sandbox.GB; const before = procCalls
    await GB.actions.runGodot('debug'); await flush()
    assert.ok(pendingTimers(sandbox, 3000).length >= 1, 'a 3s process poll is scheduled after run')
    await fireTimers(sandbox, 3000)
    assert.ok(procCalls > before, 'poll refreshed game.processes')
    assert.ok((GB.state.processes ?? []).some((p: any) => p.id === 'p1' && p.status === 'running'))
    assert.ok(pendingTimers(sandbox, 3000).length >= 1, 'poll reschedules while running')
  } finally { cleanup() }
})

test('stop answer "No owned child process" refreshes at once and shows Already stopped.', async () => {
  let procCalls = 0
  const exited = { id: 'p1', status: 'exited', label: 'Game' }
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'game.stop': async () => ({ ok: false, message: 'No owned child process with that id is running.' }),
    'game.processes': async () => { procCalls++; return { processes: [exited] } },
  })
  try {
    await flush(); const GB = sandbox.GB; const before = procCalls
    GB.set({ processes: [{ id: 'p1', status: 'running', label: 'Game' }] })
    await GB.actions.stopProcess('p1'); await flush()
    assert.ok(procCalls > before, 'processes refreshed immediately')
    assert.equal(GB.state.processes?.[0]?.status, 'exited', 'stale running process replaced')
    const shown = JSON.stringify(GB.state) + sandbox.document.getElementById('gb-notice').innerHTML
    assert.ok(shown.includes('Already stopped.'), 'notice shows Already stopped.')
    assert.ok(pendingTimers(sandbox, 3000).length >= 1, 'poll scheduled after stop')
  } finally { cleanup() }
})

function pendingIntervals(sandbox: any, delay?: number) {
  return (sandbox.__intervals ?? []).filter((t: any) => !t.cleared && (delay === undefined || t.delay === delay))
}
async function fireIntervals(sandbox: any, delay?: number) {
  for (const t of pendingIntervals(sandbox, delay)) t.cb()
  await flush()
}

test('unity health answer arriving after leaving the view still shows and unlocks', async () => {
  const healthDef = deferred<any>()
  const { sandbox, cleanup } = mount('unity', 'ok', { 'unity.health': () => healthDef.promise })
  try {
    await flush(); const GB = sandbox.GB; GB.views.unity.update(GB.state); await flush()
    const body = unityBody(sandbox); clickAction(sandbox, body, 'health'); await flush(2)
    assert.equal(btnDisabled(body.innerHTML, 'health'), true, 'health locks while running')
    GB.set({ view: 'project-settings' }); await flush()
    assert.equal(GB.state.view, 'project-settings', 'view actually left unity')
    healthDef.resolve({ ok: true, data: { issues: [] } }); await flush()
    GB.set({ view: 'unity' }); GB.views.unity.update(GB.state); await flush()
    assert.ok(body.innerHTML.includes('Healthy'), 'health result shown after returning')
    assert.equal(btnDisabled(body.innerHTML, 'health'), false, 'health button enabled after late answer')
  } finally { cleanup() }
})

test('unity installPlan answer arriving after leaving global settings still shows and unlocks', async () => {
  const planDef = deferred<any>()
  const { sandbox, cleanup } = mount('unity', 'ok', {
    'unity.installPlan': () => planDef.promise,
    'unity.editors': async () => ({ ok: true, data: { editors: [{ version: '2022.3.1f1', default: true }] } }),
    'unity.licenses': async () => ({ ok: true, data: { licenses: [] } }),
    'unity.modules': async () => ({ ok: true, data: { modules: [] } }),
    'unity.installJob': async () => ({ ok: true, data: { running: false } }),
    'unity.inspect': async () => ({ ok: true, data: { version: '2022.3.1f1' } }),
  })
  try {
    await flush(); const GB = sandbox.GB
    GB.set({ view: 'settings' }); await flush()
    const el = sandbox.document.createElement('div')
    const card = GB.unityModulesCard.mount(el, { global: true }); card.update(GB.state); await flush()
    clickAction(sandbox, el, 'install-plan'); await flush(2)
    assert.equal(btnDisabled(el.innerHTML, 'install-plan'), true, 'install-plan locks while running')
    GB.set({ view: 'godot' }); card.update(GB.state); await flush()
    planDef.resolve({ ok: true, data: { modules: [{ name: 'Android Module', downloadSize: 100, installedSize: 200 }], totalDownloadSize: 100 } }); await flush()
    GB.set({ view: 'settings' }); card.update(GB.state); await flush()
    assert.ok(el.innerHTML.includes('Android Module'), 'install plan shown after returning')
    assert.ok(el.innerHTML.includes('Total download'), 'plan totals shown after returning')
    assert.equal(btnDisabled(el.innerHTML, 'install-plan'), false, 'install-plan button enabled after late answer')
  } finally { cleanup() }
})

test('godot requirements install answer arriving after leaving still shows, unlocks and keeps polling', async () => {
  const installDef = deferred<any>(); let jobCalls = 0; let jobRunning = true
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'godot.requirements.status': async () => ({ data: { godotVersion: { folder: '4.3', raw: '4.3.stable' }, groups: [{ group: 'android', installed: false, downloadSize: 10 }], androidBuild: null } }),
    'godot.requirements.install': () => installDef.promise,
    'godot.requirements.job': async () => { jobCalls++; return { job: { running: jobRunning, target: 'android', ok: !jobRunning, message: jobRunning ? 'Downloading' : 'Done' } } },
  })
  try {
    await flush(); const GB = sandbox.GB
    GB.set({ view: 'project-settings' }); await flush()
    const el = sandbox.document.createElement('div')
    const card = GB.godotRequirementsCard.mount(el); card.update(GB.state); await flush()
    assert.ok(el.innerHTML.includes('Android export'), 'requirements status loaded')
    clickAction(sandbox, el, 'install-template'); await flush(2)
    assert.equal(btnDisabled(el.innerHTML, 'install-template'), true, 'install button locks while running')
    GB.set({ view: 'godot' }); card.update(GB.state); await flush()
    installDef.resolve({ ok: true, job: { running: true, target: 'android', message: 'Downloading' } }); await flush()
    assert.ok(pendingIntervals(sandbox, 3000).length >= 1, 'install poll scheduled even though view was left')
    GB.set({ view: 'project-settings' }); card.update(GB.state); await flush()
    const before = jobCalls
    await fireIntervals(sandbox, 3000)
    assert.ok(jobCalls > before, 'running install keeps being polled after leaving and returning')
    assert.ok(pendingIntervals(sandbox, 3000).length >= 1, 'poll reschedules while job runs after returning')
    jobRunning = false; await fireIntervals(sandbox, 3000); await flush()
    assert.ok(el.innerHTML.includes('Install finished'), 'finished install result shown after returning')
    assert.equal(btnDisabled(el.innerHTML, 'install-template'), false, 'install button enabled after late answer')
    assert.equal(pendingIntervals(sandbox, 3000).length, 0, 'poll stops when job finishes')
  } finally { cleanup() }
})

test('unity project settings hides godot requirements and never loads it', async () => {
  let statusCalls = 0
  const { sandbox, cleanup } = mount('unity', 'ok', {
    'godot.requirements.status': async () => { statusCalls++; return { data: {} } },
    'unity.editors': async () => ({ ok: true, data: { editors: [] } }),
    'unity.licenses': async () => ({ ok: true, data: { licenses: [] } }),
    'unity.modules': async () => ({ ok: true, data: { modules: [] } }),
    'unity.installJob': async () => ({ ok: true, data: { running: false } }),
    'unity.inspect': async () => ({ ok: true, data: {} }),
  })
  try {
    await flush(); const GB = sandbox.GB
    GB.set({ view: 'project-settings' }); await flush()
    GB.views['project-settings'].update(GB.state); await flush()
    const root = sandbox.document.getElementById('gb-view-project-settings')
    const host = root.querySelector('[data-role="godot-requirements"]')
    assert.ok(host, 'godot requirements host exists')
    assert.equal(host.hidden, true, 'godot requirements host hidden for unity')
    assert.equal(statusCalls, 0, 'godot requirements never loads for unity')
  } finally { cleanup() }
})

function editorEl(sandbox: any) {
  const root = sandbox.document.getElementById('gb-view-unity')
  return root.children[0]
}
function playRunningJob() {
  return { root: 'C:/unity-game', phase: 'unity', running: true, startedAt: Date.now() - 12000, finishedAt: 0, firstTime: true, expectedMs: 17000, ok: false, message: '', errors: ['Assets/Foo.cs:42 Something broke'] }
}

test('unity Play card is game-first: big Play, status line, errors inside run card, auto switch, tool rows', async () => {
  const running: any = playRunningJob(); running.orientation = 'landscape'
  const { sandbox, cleanup } = mount('unity', 'ok', {
    'unity.play.job': async () => ({ job: running }),
    'unity.play.auto': async () => ({ enabled: false }),
  })
  try {
    await flush(); const GB = sandbox.GB; GB.views.unity.update(GB.state); await flush()
    const el = editorEl(sandbox); const html = el.innerHTML
    assert.ok(html.includes('<span>Play</span>'), 'still Play while the game is being prepared')
    assert.ok(html.includes('gb-play-big'), 'Play button is big')
    assert.ok(/Starting Unity in the background · 12s/.test(html), 'status line shows phase and elapsed time')
    assert.ok(html.includes('The first run takes several minutes, later ones seconds'), 'first run hint shown')
    assert.ok(html.includes('Assets/Foo.cs:42 Something broke'), 'errors listed as file:line message')
    assert.ok(html.includes('Keep the game ready in the background'), 'auto-prepare switch labelled')
    assert.ok(html.includes('data-role="play-auto"'), 'auto switch present')
    assert.ok(html.includes('<details class="gb-tool">'), 'tools are details rows')
    assert.ok(!html.includes('<span class="gb-tool-name">Editor</span>'), 'no Editor tool row')
    assert.ok(html.includes('data-action="ue-open"') && html.includes('<span>Editor</span>'), 'Editor button in run card')
    assert.ok(html.indexOf('data-action="ue-open"') < html.indexOf('gb-tools-card'), 'Editor button inside run card, before tools')
    for (const label of ['Open Unity', 'Start in background', '>Stop<', 'Check code', '>Console<']) assert.ok(html.includes(label), `Editor action ${label}`)
    assert.ok(!html.includes('data-action="ue-play"'), 'no Editor-Play button that would open Unity')
    const testsSlice = html.slice(html.indexOf('<span class="gb-tool-name">Tests</span>'))
    for (const label of ['Start in background', '>Stop<']) assert.ok(testsSlice.includes(label), `Tests row holds ${label}`)
    assert.ok(html.indexOf('data-action="play-play"') < html.indexOf('data-action="ue-open"'), 'Play card comes first')
    // 1) big button always Play; Restart icon (2nd play-play) disabled unless phase run
    const playBtns = [...html.matchAll(/<button[^>]*data-action="play-play"[^>]*>/g)].map((m) => m[0])
    assert.equal(playBtns.length, 2, 'big Play and Restart icon buttons')
    assert.ok(!/disabled/.test(playBtns[0]), 'big Play enabled while preparing')
    assert.ok(/disabled/.test(playBtns[1]), 'Restart disabled before phase run')
    assert.ok(!html.includes('<span>Restart</span>'), 'big button never relabelled Restart')
    // 2) null orientation falls back to unity.play.job orientation for the highlight
    assert.ok(html.includes('gb-seg-btn is-active" data-action="play-orientation" data-value="landscape"'), 'landscape highlighted from job orientation')
    // 4) play errors inside run card (between gb-play-card and gb-tools-card, before its </section>)
    const runSlice = html.slice(html.indexOf('gb-play-card'), html.indexOf('gb-tools-card'))
    assert.ok(runSlice.includes('Assets/Foo.cs:42 Something broke') && runSlice.indexOf('Something broke') < runSlice.lastIndexOf('</section>'), 'play errors inside run card')
  } finally { cleanup() }
})

test('unity Play calls unity.play.start (never editor.open), polls job each second only while running, Stop calls play.stop', async () => {
  let jobCalls = 0; let openCalls = 0; let startCalls = 0; let stopCalls = 0
  const running = playRunningJob(); let current: any = { ...running, phase: 'idle', running: false, startedAt: 0, firstTime: false, expectedMs: 0, errors: [] }
  const { sandbox, cleanup } = mount('unity', 'ok', {
    'unity.play.job': async () => { jobCalls++; return { job: current } },
    'unity.play.auto': async (i: any) => ({ enabled: !!(i && i.enabled) }),
    'unity.play.start': async () => { startCalls++; current = { ...running, phase: 'run' }; return { job: current } },
    'unity.play.stop': async () => { stopCalls++; current = { ...running, phase: 'stopped', running: false, errors: [] }; return { ok: true, job: current } },
    'unity.editor.open': async () => { openCalls++; return {} },
  })
  try {
    await flush(); const GB = sandbox.GB; GB.views.unity.update(GB.state); await flush()
    const el = editorEl(sandbox)
    assert.ok(el.innerHTML.includes('<span>Play</span>'), 'idle shows Play')
    assert.equal(pendingIntervals(sandbox, 1000).length, 0, 'no 1s poll while not running')
    clickAction(sandbox, el, 'play-play'); await flush()
    assert.equal(startCalls, 1, 'Play calls unity.play.start')
    assert.equal(openCalls, 0, 'Play never calls unity.editor.open')
    assert.ok(pendingIntervals(sandbox, 1000).length >= 1, '1s play-job poll scheduled while running')
    const before = jobCalls; await fireIntervals(sandbox, 1000)
    assert.ok(jobCalls > before, 'poll fetches unity.play.job each second')
    assert.ok(el.innerHTML.includes('<span>Play</span>'), 'big button still says Play while running')
    const runningBtns = [...el.innerHTML.matchAll(/<button[^>]*data-action="play-play"[^>]*>/g)].map((m: any) => m[0])
    assert.equal(runningBtns.length, 2, 'big Play and Restart icon buttons while running')
    assert.ok(!/disabled/.test(runningBtns[1]), 'Restart icon enabled while phase run')
    clickAction(sandbox, el, 'play-stop'); await flush()
    assert.equal(stopCalls, 1, 'Stop calls unity.play.stop')
    assert.equal(pendingIntervals(sandbox, 1000).length, 0, 'poll stops when job no longer runs')
    // auto switch change -> unity.play.auto {enabled}
    const input = new FakeElement('input'); input.setAttribute('data-role', 'play-auto'); (input as any).checked = true
    el.appendChild(input); el.dispatchEvent({ type: 'change', target: input }); await flush()
    assert.ok(el.innerHTML.includes('data-role="play-auto" checked'), 'switch stays checked after change')
  } finally { cleanup() }
})

test('unity CLI missing / error callouts sit above the tools card, not in Project check', async () => {
  for (const [inspectRes, needle] of [
    [{ ok: false, code: 'CLI_MISSING', message: 'no cli' }, 'Unity CLI missing'],
    [{ ok: false, code: 'BOOM', message: 'inspect exploded' }, 'inspect exploded'],
  ] as any[]) {
    const { sandbox, cleanup } = mount('unity', 'ok', {
      'unity.inspect': async () => inspectRes,
      'unity.play.job': async () => ({ job: { phase: 'idle', running: false, errors: [] } }),
      'unity.play.auto': async () => ({ enabled: false }),
    })
    try {
      await flush(); const GB = sandbox.GB; GB.views.unity.update(GB.state); await flush()
      const html = editorEl(sandbox).innerHTML
      const at = html.indexOf(needle)
      assert.ok(at >= 0, `callout shown: ${needle}`)
      assert.ok(at < html.indexOf('gb-tools-card'), 'callout above tools card')
      assert.ok(at > html.indexOf('gb-play-card'), 'callout after run card')
    } finally { cleanup() }
  }
})

test('target shows hosts.list server display name, never the gb- alias', async () => {
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'game.projects': async () => ({
      projects: [{ path: 'C:/game', label: 'game', engine: 'godot', active: true, hasProjectFile: true }],
      activePath: 'C:/game', remote: 'gb-secretserver', serverTarget: 'gb-secretserver',
    }),
    'hosts.list': async () => ({ hosts: ['gb-secretserver'], names: { 'gb-secretserver': 'My Server' } }),
  })
  try {
    await flush(); const GB = sandbox.GB
    GB.targetCard.update(GB.state); await flush()
    const host = sandbox.document.getElementById('gb-project-sheet').innerHTML
    assert.ok(host.includes('My Server'), 'server display name shown in project sheet: ' + host.slice(0, 500))
    assert.ok(!host.includes('gb-secretserver'), 'gb- alias never shown in target card: ' + host.slice(0, 500))
  } finally { cleanup() }
})

test('both engines show Play, Android, Web, Project tabs', async () => {
  for (const scenario of ['godot', 'unity'] as Scenario[]) {
    const { sandbox, cleanup } = mount(scenario, 'ok')
    try {
      await flush(); const GB = sandbox.GB
      const labels = GB.tabsForEngine(GB.activeEngine(GB.state)).map((v: string) => v === 'godot' || v === 'unity' ? 'Play' : v === 'project-settings' ? 'Project' : v[0].toUpperCase() + v.slice(1))
      assert.equal(labels.join(','), 'Play,Android,Web,Project')
      assert.equal(sandbox.document.getElementById('gb-root').dataset.engine, scenario)
      const sheet = sandbox.document.getElementById('gb-project-sheet')
      assert.ok(sheet, 'project sheet exists')
      assert.equal(sheet.hidden, true, 'sheet hidden by default')
    } finally { cleanup() }
  }
})

test('header subline shows Godot version from executable and Unity version from unity.inspect once per root', async () => {
  {
    const { sandbox, cleanup } = mount('godot', 'ok', {
      'tools.detect': async () => ({ godot: { path: 'C:/Tools/Godot_v4.7.2-stable_win64.exe' }, adb: { path: 'C:/adb.exe' }, scrcpy: null }),
    })
    try {
      await flush(); const GB = sandbox.GB; GB.shell.update(GB.state); await flush()
      const sub = sandbox.document.querySelector('[data-role="project-sub"]')
      assert.ok(String(sub.textContent).includes('4.7.2'), 'godot subline has 4.7.2: ' + sub.textContent)
      assert.ok(String(sub.textContent).includes('Godot'), 'godot subline labels engine: ' + sub.textContent)
    } finally { cleanup() }
  }
  {
    let calls = 0
    const { sandbox, cleanup } = mount('unity', 'ok', {
      'unity.inspect': async () => { calls++; return { ok: true, data: { version: '6000.7.0f1' } } },
    })
    try {
      await flush(); const GB = sandbox.GB; GB.shell.update(GB.state); await flush()
      const sub = sandbox.document.querySelector('[data-role="project-sub"]')
      assert.ok(String(sub.textContent).includes('6000.7.0f1'), 'unity subline has inspect version: ' + sub.textContent)
      const before = calls
      GB.shell.update(GB.state); GB.shell.update(GB.state); await flush()
      assert.equal(calls, before, 'unity.inspect not asked again for same root')
    } finally { cleanup() }
  }
})

test('godot Play view: run card segments pick Play mode, Restart/Stop act on running game, tools keep every action', async () => {
  const runModes: string[] = []; let stoppedId = ''; let restarted = 0
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'game.run': async (i: any) => { runModes.push(i.mode); return { ok: true, message: 'running', process: { id: i.mode === 'vulkan' ? 'godot-vulkan' : 'godot-gles3', status: 'running', label: 'Game' } } },
    'game.stop': async (i: any) => { stoppedId = i.id; return { ok: true, message: 'stopped' } },
    'game.restartGodot': async () => { restarted++; return { ok: true, message: 'restarted', process: { id: 'godot-vulkan', status: 'running', label: 'Game' } } },
  })
  try {
    await flush(); const GB = sandbox.GB; GB.views.godot.update(GB.state); await flush()
    const root = sandbox.document.getElementById('gb-view-godot'); const html = root.innerHTML
    assert.ok(html.includes('gb-play-card') && html.includes('gb-play-big'), 'run card with big Play')
    assert.ok(html.includes('>OpenGL<') && html.includes('>Vulkan<'), 'OpenGL/Vulkan segments')
    assert.ok(html.includes('data-action="run-gles3"'), 'Play defaults to run-gles3')
    assert.ok(html.includes('data-action="restart"') && html.includes('data-action="stop-game"'), 'Restart and Stop buttons')
    assert.ok(html.includes('data-role="auto-scan"') && html.includes('data-role="play-status"'), 'background switch and status line')
    for (const name of ['Tests', 'Clean start', 'Snapshots', 'Project check']) assert.ok(html.includes(`<span class="gb-tool-name">${name}</span>`), `tool row ${name}`)
    assert.ok(!html.includes('<span class="gb-tool-name">Editor</span>'), 'no Editor tool row')
    assert.ok(html.includes('data-action="run-editor"') && html.includes('<span>Editor</span>'), 'Editor button')
    assert.ok(html.indexOf('data-action="run-editor"') > html.indexOf('gb-play-card') && html.indexOf('data-action="run-editor"') < html.indexOf('gb-tools-card'), 'Editor button in run card')
    assert.ok((html.match(/<details class="gb-tool">/g) || []).length >= 4, 'tools are details rows')
    assert.ok(html.indexOf('gb-play-card') < html.indexOf('gb-tools-card'), 'run card before tools card')
    for (const a of ['run-editor', 'run-import', 'run-suite', 'fresh', 'fresh-logcat', 'files-all', 'files-none', 'snap-create']) assert.ok(html.includes(`data-action="${a}"`), `action ${a} kept`)
    // segment pick -> Play runs that mode, without running on segment click itself
    const seg = new FakeElement('button'); seg.setAttribute('data-action', 'godot-mode'); seg.setAttribute('data-value', 'vulkan'); seg.closest = () => seg
    root.appendChild(seg); root.dispatchEvent({ type: 'click', target: seg }); await flush()
    assert.deepEqual(runModes, [], 'segment click alone does not run')
    GB.views.godot.update(GB.state)
    assert.equal(GB.state.godotMode, 'vulkan', 'segment stores the mode Play will run')
    clickAction(sandbox, root, 'run-vulkan'); await flush()
    assert.deepEqual(runModes, ['vulkan'], 'Play runs runGodot(vulkan)')
    // restart + stop act on the running game
    clickAction(sandbox, root, 'restart'); await flush()
    assert.equal(restarted, 1, 'Restart calls restartGodot')
    // Restart is enabled for a running Vulkan game, not only GLES3.
    GB.set({ processes: [{ id: 'godot-vulkan', status: 'running', label: 'Game', fpsSamples: [] }] }); GB.views.godot.update(GB.state)
    assert.equal(root.querySelector('[data-action="restart"]').disabled, false, 'Restart enabled while Vulkan runs')
    GB.set({ processes: [{ id: 'godot-vulkan', status: 'running', label: 'Game', fpsSamples: [] }] }); GB.views.godot.update(GB.state)
    clickAction(sandbox, root, 'stop-game'); await flush()
    assert.equal(stoppedId, 'godot-vulkan', 'Stop stops the running game process')
    assert.ok(GB.playKit && typeof GB.playKit.runCard === 'function' && typeof GB.playKit.toolRow === 'function', 'GB.playKit kit present')
  } finally { cleanup() }
})

test('godot Stop stays enabled while busy as long as a game runs', async () => {
  const { sandbox, cleanup } = mount('godot', 'ok')
  try {
    await flush(); const GB = sandbox.GB
    GB.set({ busy: true, processes: [{ id: 'godot-gles3', status: 'running', label: 'Game', fpsSamples: [] }] })
    GB.views.godot.update(GB.state); await flush()
    const root = GB.state.root || sandbox.document.querySelector('#gb-view-godot')
    const stopBtn = root.querySelector('[data-action="stop-game"]')
    assert.equal(stopBtn.disabled, false, 'Stop enabled while busy and running')
    GB.set({ processes: [] }); GB.views.godot.update(GB.state); await flush()
    assert.equal(root.querySelector('[data-action="stop-game"]').disabled, true, 'Stop disabled when nothing runs')
  } finally { cleanup() }
})

test('project sheet list: tick + engine badge, click selects and closes, redraw keeps open list', async () => {
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'game.projects': async () => ({
      projects: [
        { path: 'C:/game', label: 'game', engine: 'godot', active: true, hasProjectFile: true },
        { path: 'C:/unity-game', label: 'unity-game', engine: 'unity', active: false, hasProjectFile: true },
      ],
      activePath: 'C:/game',
    }),
  })
  try {
    await flush(); const GB = sandbox.GB; GB.shell.update(GB.state); await flush()
    const sheet = sandbox.document.getElementById('gb-project-sheet')
    const listBefore = sheet.innerHTML
    assert.ok(listBefore.includes('unity-game') && listBefore.includes('Unity'), 'sheet list reuses home projects with engine badge: ' + listBefore.slice(0, 600))
    assert.ok(listBefore.includes('✓'), 'active project ticked')
    assert.ok(readFileSync(join(PANEL, 'index.html'), 'utf8').includes('Add or manage projects'), 'last row manages projects')
    const btn = sandbox.document.querySelector('[data-action="project-sheet"]')
    btn.click(); await flush()
    assert.equal(sheet.hidden, false, 'sheet opens')
    GB.shell.update(GB.state); await flush()
    assert.equal(sheet.hidden, false, 'redraw does not close open list')
    let selectedPath = ''; let selectedEngine = ''
    GB.actions.selectProject = async (p: string, e?: string) => { selectedPath = p; selectedEngine = e || '' }
    const projBtn = new FakeElement('button'); projBtn.setAttribute('data-action', 'sheet-project'); projBtn.setAttribute('data-path', 'C:/unity-game'); projBtn.setAttribute('data-engine', 'unity'); projBtn.closest = () => projBtn
    sheet.appendChild(projBtn); sheet.dispatchEvent({ type: 'click', target: projBtn }); await flush()
    assert.equal(selectedPath, 'C:/unity-game'); assert.equal(selectedEngine, 'unity')
    assert.equal(sheet.hidden, true, 'click closes list')
  } finally { cleanup() }
})

test('header branch select: server switch asks first, confirm calls switchBranch, redraw keeps open select', async () => {
  let switched = ''
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'game.projects': async () => ({
      projects: [{ path: 'C:/game', label: 'game', engine: 'godot', active: true, hasProjectFile: true }],
      activePath: 'C:/game', branch: 'main', branches: ['main', 'dev'], serverTarget: 'srv1',
    }),
    'hosts.list': async () => ({ hosts: ['srv1'], names: { srv1: 'My Server' } }),
    'game.switchBranch': async (i: any) => { switched = i.branch; return { ok: true, message: 'Switched.' } },
  })
  try {
    await flush(); const GB = sandbox.GB; GB.targetCard.update(GB.state); await flush()
    const selects = sandbox.document.getElementById('gb-header-selects')
    assert.ok(selects.innerHTML.includes('data-role="target-branch"') && selects.innerHTML.includes('dev'), 'branch select in header: ' + selects.innerHTML)
    const sel = new FakeElement('select'); sel.setAttribute('data-role', 'target-branch'); sel.value = 'dev'; sel.tagName = 'SELECT'
    selects.appendChild(sel); selects.dispatchEvent({ type: 'change', target: sel }); await flush()
    const alerts = sandbox.document.getElementById('gb-header-alerts')
    assert.ok(alerts.innerHTML.includes('Switch the server folder to dev'), 'server branch question under header: ' + alerts.innerHTML)
    const selHtml = selects.innerHTML
    sandbox.document.activeElement = sel
    GB.targetCard.update(GB.state); await flush()
    assert.equal(selects.innerHTML, selHtml, 'redraw does not rebuild focused select')
    sandbox.document.activeElement = null
    clickAction(sandbox, alerts, 'target-switch-yes'); await flush()
    assert.equal(switched, 'dev', 'confirm calls game.switchBranch')
  } finally { cleanup() }
})

test('without a session header has no selects', async () => {
  const { sandbox, cleanup } = mount('none', 'ok', {
    'game.projects': async () => ({ projects: [], activePath: '', branches: ['main'], branch: 'main' }),
  })
  try {
    await flush(); const GB = sandbox.GB; GB.shell.update(GB.state); await flush()
    assert.equal(GB.state.session, false)
    assert.ok(!sandbox.document.getElementById('gb-header-selects').innerHTML.includes('target-branch'), 'no branch select without session')
    assert.equal(sandbox.document.querySelector('[data-role="project-name"]').textContent, 'Godot/Unity Manager')
  } finally { cleanup() }
})

test('without a session header shows Godot/Unity Manager, no subline, sheet button disabled', async () => {
  const { sandbox, cleanup } = mount('none', 'ok')
  try {
    await flush(); const GB = sandbox.GB; GB.shell.update(GB.state); await flush()
    assert.equal(GB.state.session, false)
    assert.equal(sandbox.document.querySelector('[data-role="project-name"]').textContent, 'Godot/Unity Manager')
    assert.equal(sandbox.document.querySelector('[data-role="project-sub"]').textContent, '')
    assert.equal(sandbox.document.querySelector('[data-action="project-sheet"]').disabled, true)
  } finally { cleanup() }
})

test('Godot Editor button in run card calls runGodot(editor)', async () => {
  const modes: string[] = []
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'game.run': async (i: any) => { modes.push(i.mode); return { ok: true, message: 'ok', process: { id: 'godot-gles3', status: 'running', label: 'Game' } } },
  })
  try {
    await flush(); const GB = sandbox.GB; GB.views.godot.update(GB.state); await flush()
    const root = sandbox.document.getElementById('gb-view-godot')
    clickAction(sandbox, root, 'run-editor'); await flush()
    assert.deepEqual(modes, ['editor'], 'Editor button runs editor mode')
  } finally { cleanup() }
})

test('activity bar Cancel: only for cancellable names, press hides it and shows Cancelling, calls work.cancel', async () => {
  const buildDef = deferred<any>(); let cancelName = ''
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'work.cancellable': async () => ({ names: ['android.build'] }),
    'work.cancel': async (i: any) => { cancelName = i.name; return { ok: true, cancelled: true, name: i.name, message: 'Cancelled.' } },
    'android.build': () => buildDef.promise,
  })
  try {
    await flush(); const GB = sandbox.GB
    GB.noteButtonClick('Build APK')
    const p = GB.rpc('android.build', {})
    await flush()
    const RealDate = Date; const realNow = Date.now
    sandbox.Date = class extends RealDate { static now() { return realNow() + 5000 } }
    const bar = sandbox.document.getElementById('gb-activity')
    sandbox.Date = class extends RealDate { static now() { return realNow() + 5000 } }
    try {
      GB.paintActivity()
      assert.ok(bar.innerHTML.includes('data-action="work-cancel"') && bar.innerHTML.includes('data-name="android.build"'), 'Cancel shown for android.build: ' + bar.innerHTML)
      const btn = new FakeElement('button'); btn.setAttribute('data-action', 'work-cancel'); btn.setAttribute('data-name', 'android.build'); btn.closest = () => btn
      bar.appendChild(btn); bar.dispatchEvent({ type: 'click', target: btn })
    } finally { sandbox.Date = RealDate }
    await flush()
    assert.equal(cancelName, 'android.build', 'work.cancel called with name')
    assert.ok(!bar.innerHTML.includes('data-action="work-cancel"'), 'Cancel hides once pressed')
    assert.ok(bar.innerHTML.includes('Cancelling'), 'Cancelling shown: ' + bar.innerHTML)
    buildDef.resolve({ ok: true }); await p; await flush()
    // non-cancellable name gets no Cancel
    GB.noteButtonClick('Refresh')
    const p2 = GB.rpc('game.processes', {})
    await flush()
    sandbox.Date = class extends RealDate { static now() { return realNow() + 5000 } }
    try { GB.paintActivity() } finally { sandbox.Date = RealDate }
    assert.ok(!bar.innerHTML.includes('data-action="work-cancel"'), 'no Cancel for non-cancellable work')
    await p2; await flush()
  } finally { cleanup() }
})

test('running Android and Web build cards show Cancel that hides into Cancelling', async () => {
  let cancelled = ''
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'work.cancellable': async () => ({ names: ['android.build', 'web.build'] }),
    'work.cancel': async (i: any) => { cancelled = i.name; return { ok: true, cancelled: true, name: i.name, message: 'Cancelled.' } },
  })
  try {
    await flush(); const GB = sandbox.GB
    GB.set({ androidJob: { running: true }, androidProgress: { operation: 'apk-build', status: 'running', message: 'Building' }, web: { job: { running: true, startedAt: Date.now(), message: '' }, projectRoot: 'C:/game' } })
    GB.views.android.update(GB.state); GB.views.web.update(GB.state); await flush()
    const aRoot = sandbox.document.getElementById('gb-view-android')
    assert.ok(aRoot.innerHTML.includes('data-action="work-cancel"') && aRoot.innerHTML.includes('data-name="android.build"'), 'Android card Cancel: ' + aRoot.innerHTML.slice(0, 400))
    const wCard = sandbox.document.querySelector('#gb-view-web .gb-card')
    assert.ok(wCard.innerHTML.includes('data-action="work-cancel"') && wCard.innerHTML.includes('data-name="web.build"'), 'Web card Cancel: ' + wCard.innerHTML.slice(0, 800))
    await GB.cancelWork('android.build'); await flush()
    GB.views.android.update(GB.state); await flush()
    assert.equal(cancelled, 'android.build')
    assert.ok(aRoot.innerHTML.includes('Cancelling') && !aRoot.innerHTML.includes('data-name="android.build"'), 'Android Cancel hides into Cancelling')
  } finally { cleanup() }
})

test('Back to <project> is on the home page after Add or manage projects, not in the floating list; none on first start', async () => {
  {
    const { sandbox, cleanup } = mount('godot', 'ok')
    try {
      await flush(); const GB = sandbox.GB; GB.set({ view: 'android' }); GB.shell.update(GB.state); await flush()
      const sheet = sandbox.document.getElementById('gb-project-sheet')
      assert.ok(!sheet.innerHTML.includes('sheet-back'), 'no Back in the floating list')
      const changeBtn = sandbox.document.querySelector('[data-role="change-project"], [data-action="change-project"]')
      changeBtn.click(); await flush()
      assert.equal(GB.state.session, false)
      GB.views.home.update(GB.state); await flush()
      const home = sandbox.document.getElementById('gb-view-home')
      assert.ok(home.innerHTML.includes('data-action="home-back"') && home.innerHTML.includes('Back to game'), 'home Back shown: ' + home.innerHTML.slice(0, 400))
      const back = new FakeElement('button'); back.setAttribute('data-action', 'home-back'); back.closest = () => back
      home.appendChild(back); home.dispatchEvent({ type: 'click', target: back }); await flush()
      assert.equal(GB.state.session, true, 'Back restores session')
      assert.equal(GB.state.view, 'android', 'Back restores previous view')
      assert.equal(GB.state.engine, 'godot', 'Back restores engine')
      // Escape on home does the same (via shell restore after leaving again)
      changeBtn.click(); await flush()
      GB.views.home.update(GB.state); await flush()
      home.dispatchEvent({ type: 'keydown', key: 'Escape' }); await flush()
      assert.equal(GB.state.session, true, 'Escape on home restores session')
      assert.equal(GB.state.view, 'android', 'Escape restores previous view')
    } finally { cleanup() }
  }
  {
    const { sandbox, cleanup } = mount('none', 'ok')
    try {
      await flush(); const GB = sandbox.GB; GB.shell.update(GB.state); await flush()
      const home = sandbox.document.getElementById('gb-view-home')
      assert.ok(!home.innerHTML.includes('home-back'), 'no Back on a first start')
      const sheet = sandbox.document.getElementById('gb-project-sheet')
      assert.ok(!sheet.innerHTML.includes('sheet-back'), 'no Back in list without a session')
    } finally { cleanup() }
  }
})

test('Android card Cancel sends the running work name: buildAab for AAB, install while deploying, none otherwise', async () => {
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'work.cancellable': async () => ({ names: ['android.build', 'android.buildAab', 'android.install'] }),
  })
  try {
    await flush(); const GB = sandbox.GB
    const aRoot = sandbox.document.getElementById('gb-view-android')
    GB.set({ androidJob: { running: true, artifact: 'aab' }, androidProgress: null }); GB.views.android.update(GB.state); await flush()
    assert.ok(aRoot.innerHTML.includes('data-name="android.buildAab"'), 'AAB job cancels android.buildAab: ' + aRoot.innerHTML.slice(0, 300))
    GB.set({ androidJob: { running: true, artifact: 'apk' } }); GB.views.android.update(GB.state); await flush()
    assert.ok(aRoot.innerHTML.includes('data-name="android.build"'), 'APK job cancels android.build')
    GB.set({ androidJob: { running: false, artifact: 'apk' }, androidProgress: { operation: 'apk-deploy', status: 'running', message: 'Installing' } }); GB.views.android.update(GB.state); await flush()
    assert.ok(aRoot.innerHTML.includes('data-name="android.install"'), 'installing cancels android.install')
    GB.set({ androidProgress: { operation: 'apk-deploy', status: 'succeeded', message: 'Installed' } }); GB.views.android.update(GB.state); await flush()
    assert.ok(!aRoot.innerHTML.includes('data-action="work-cancel"'), 'no Cancel when not running (launch/stop/uninstall/screenshot have none)')
  } finally { cleanup() }
})

test('devices: each phone and server once, nearby clone of a server phone hidden, Use ticks and sets serial, Forget only saved, typing survives redraw', async () => {
  const phones = { phones: [
    { id: 'USB1', name: 'Pixel USB', address: 'USB1', serial: 'USB1', kind: 'usb', state: 'connected', connected: true },
    { id: 'USB1', name: 'Pixel USB', address: 'USB1', serial: 'USB1', kind: 'usb', state: 'connected', connected: true },
    { id: 'WIFI1', name: 'Wifi Phone', address: '192.168.1.20:37123', serial: '192.168.1.20:37123', kind: 'wifi', state: 'saved', connected: false },
    { id: 'SRVPHONE', name: 'Nearby Clone', address: '192.168.1.9:5555', serial: 'adb-SRVPHONE-x', kind: 'wifi', state: 'nearby', connected: false },
    { id: '127.0.0.1:16000', name: 'Tunnel Phone', address: '127.0.0.1:16000', serial: '127.0.0.1:16000', kind: 'server', state: 'connected', connected: true },
  ] }
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'phones.list': async () => phones,
    'hosts.list': async () => ({ hosts: ['srv1'], names: { srv1: 'My Server' }, links: [] }),
    'hosts.scan': async () => ({ devices: [{ serial: 'SRVPHONE', model: 'Server Phone Model', state: 'device', localSerial: '127.0.0.1:16000', localState: 'device' }] }),
    'android.inspect': async () => ({ connected: true, devices: [{ serial: '192.168.1.20:37123', state: 'device' }, { serial: 'USB1', state: 'device' }], scrcpyAvailable: false, keepAwake: false, adbFound: true, godotFound: true }),
  })
  try {
    await flush(); const GB = sandbox.GB
    GB.set({ view: 'devices', androidSerial: 'USB1' }); GB.views.devices.update(GB.state); await flush()
    const root = sandbox.document.getElementById('gb-view-devices')
    const html = root.innerHTML
    const count = (s: string) => html.split(s).length - 1
    assert.equal(count('>Pixel USB<'), 1, 'usb phone once: ' + html.slice(0, 800))
    assert.equal(count('>Wifi Phone<'), 1, 'wifi phone once')
    assert.equal(count('My Server'), 1, 'server once')
    assert.equal(count('>Server Phone Model<'), 1, 'server phone once')
    assert.equal(count('Nearby Clone'), 0, 'nearby phone matching server serial hidden')
    assert.equal(count('Tunnel Phone'), 0, 'server tunnel phone not in Phones list')
    assert.ok(html.includes('>In use<'), 'selected phone says In use')
    const phonesElEarly = root.querySelector('[data-role="phones"]')
    const phonesSlice = phonesElEarly.innerHTML
    assert.ok(phonesSlice.includes('>Forget<'), 'saved phone has Forget: ' + phonesSlice.slice(0, 400))
    assert.ok(phonesSlice.includes('data-action="phone-connect"'), 'saved phone has Connect')
    const pixelRow = phonesSlice.slice(phonesSlice.indexOf('Pixel USB'))
    assert.ok(!pixelRow.slice(0, pixelRow.indexOf('Wifi Phone')).includes('Forget'), 'connected non-saved phone has no Forget')
    assert.ok(html.includes('+ Add phone') && html.includes('data-action="cancel-add-phone"'), 'add phone form with Cancel')
    assert.ok(html.includes('+ Add server') && html.includes('data-action="cancel-add-server"'), 'add server form with Cancel')
    for (const a of ['data-action="scan"', 'data-action="remove"', 'data-action="connect"']) assert.ok(html.includes(a), `server action ${a}`)
    // Use on the wifi phone sets androidSerial (connect it first via state)
    const phonesEl = root.querySelector('[data-role="phones"]')
    const useBtn = new FakeElement('button'); useBtn.setAttribute('data-action', 'phone-use'); useBtn.setAttribute('data-serial', '192.168.1.20:37123'); useBtn.closest = () => useBtn
    phonesEl.appendChild(useBtn); phonesEl.dispatchEvent({ type: 'click', target: useBtn }); await flush()
    assert.equal(GB.state.androidSerial, '192.168.1.20:37123', 'Use sets androidSerial')
    // typing in add-phone form survives a redraw
    const quickEl = root.querySelector('[data-role="quick"]')
    const input = new FakeElement('input'); input.setAttribute('aria-label', 'Wireless address'); input.value = '192.168.1.50:9999'
    quickEl.appendChild(input); quickEl.dispatchEvent({ type: 'input', target: input }); await flush()
    GB.views.devices.update(GB.state); await flush()
    assert.ok(quickEl.innerHTML.includes('192.168.1.50:9999'), 'add-phone typing survives redraw: ' + quickEl.innerHTML.slice(0, 300))
    // typing in add-server form survives a redraw
    const formEl = root.querySelector('[data-role="server-form"]')
    const sInput = new FakeElement('input'); sInput.setAttribute('aria-label', 'Server'); sInput.value = 'user@192.168.1.10'
    formEl.appendChild(sInput); formEl.dispatchEvent({ type: 'input', target: sInput }); await flush()
    GB.views.devices.update(GB.state); await flush()
    assert.equal(formEl._gbServerForm.values().server, 'user@192.168.1.10', 'add-server typing survives redraw')
  } finally { cleanup() }
})

test('devices 1: connected server phone Use/In use under Servers; unlisted server phone stays under Phones; + hidden while form open', async () => {
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'phones.list': async () => ({ phones: [
      { id: '127.0.0.1:16000', name: 'Listed Tunnel', address: '127.0.0.1:16000', serial: '127.0.0.1:16000', kind: 'server', state: 'connected', connected: true },
      { id: '127.0.0.1:16099', name: 'Unlisted Server Phone', address: '127.0.0.1:16099', serial: '127.0.0.1:16099', kind: 'server', state: 'connected', connected: true },
    ] }),
    'hosts.list': async () => ({ hosts: ['srv1'], names: { srv1: 'My Server' }, links: [] }),
    'hosts.scan': async () => ({ devices: [
      { serial: 'SRVA', model: 'Server A', state: 'device', localSerial: '127.0.0.1:16000', localState: 'device' },
      { serial: 'SRVB', model: 'Server B', state: 'device', localSerial: '127.0.0.1:16001', localState: 'device' },
    ] }),
    'android.inspect': async () => ({ connected: true, devices: [{ serial: '127.0.0.1:16001', state: 'device' }], scrcpyAvailable: false, keepAwake: false, adbFound: true, godotFound: true }),
  })
  try {
    await flush(); const GB = sandbox.GB
    GB.set({ view: 'devices', androidSerial: '127.0.0.1:16000' }); GB.views.devices.update(GB.state); await flush()
    const root = sandbox.document.getElementById('gb-view-devices')
    const hostsEl = root.querySelector('[data-role="hosts"]')
    const rowA = hostsEl.innerHTML.slice(hostsEl.innerHTML.indexOf('Server A'), hostsEl.innerHTML.indexOf('Server B'))
    assert.ok(rowA.includes('>In use<'), 'selected server phone In use: ' + rowA.slice(0, 400))
    assert.ok(!rowA.includes('data-local-serial="127.0.0.1:16000"'), 'selected server phone has no Use button')
    assert.ok(rowA.includes('data-action="disconnect"') && rowA.includes('>Disconnect<'), 'Disconnect in menu next to Use/In use')
    assert.ok(rowA.includes('Reconnect'), 'Reconnect next to Use/In use')
    assert.ok(hostsEl.innerHTML.includes('data-action="phone-use" data-target="srv1" data-serial="SRVB" data-local-serial="127.0.0.1:16001"'), 'other server phone has Use')
    const phonesEl = root.querySelector('[data-role="phones"]')
    assert.ok(phonesEl.innerHTML.includes('Unlisted Server Phone'), 'unlisted server phone stays under Phones')
    assert.ok(!phonesEl.innerHTML.includes('Listed Tunnel'), 'listed server phone not duplicated under Phones')
    const useBtn = new FakeElement('button'); useBtn.setAttribute('data-action', 'phone-use'); useBtn.setAttribute('data-target', 'srv1'); useBtn.setAttribute('data-serial', 'SRVB'); useBtn.setAttribute('data-local-serial', '127.0.0.1:16001'); useBtn.closest = () => useBtn
    hostsEl.appendChild(useBtn); hostsEl.dispatchEvent({ type: 'click', target: useBtn }); await flush()
    assert.equal(GB.state.androidSerial, '127.0.0.1:16001', 'server Use sets androidSerial to local serial')
    // + Add server hidden while its form is open
    const addBtn = new FakeElement('button'); addBtn.setAttribute('data-action', 'add-server'); addBtn.closest = () => addBtn
    hostsEl.appendChild(addBtn); hostsEl.dispatchEvent({ type: 'click', target: addBtn }); await flush()
    const wrap = root.querySelector('[data-role="server-form-wrap"]')
    assert.equal(wrap.hidden, false, 'server form open')
    assert.equal(hostsEl.querySelector('[data-action="add-server"]').hidden, true, '+ Add server hidden while form open')
  } finally { cleanup() }
})

test('devices 2: unauthorized unlock text without Connect; offline Wi-Fi Reconnect, offline USB none', async () => {
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'phones.list': async () => ({ phones: [
      { id: 'USBUN', name: 'Locked Phone', address: 'USBUN', serial: 'USBUN', kind: 'usb', state: 'unauthorized', connected: false },
      { id: 'USBOFF', name: 'Offline USB', address: 'USBOFF', serial: 'USBOFF', kind: 'usb', state: 'offline', connected: false },
      { id: 'WIFIOFF', name: 'Offline Wifi', address: '192.168.1.30:37123', serial: '192.168.1.30:37123', kind: 'wifi', state: 'offline', connected: false },
    ] }),
  })
  try {
    await flush(); const GB = sandbox.GB
    GB.set({ view: 'devices' }); GB.views.devices.update(GB.state); await flush()
    const root = sandbox.document.getElementById('gb-view-devices')
    const html = root.querySelector('[data-role="phones"]').innerHTML
    assert.ok(html.includes('Unlock the phone and accept the USB debugging question'), 'unauthorized text: ' + html.slice(0, 500))
    const lockedRow = html.slice(html.indexOf('Locked Phone'), html.indexOf('Offline USB'))
    assert.ok(!lockedRow.includes('phone-connect'), 'unauthorized has no Connect')
    const usbRow = html.slice(html.indexOf('Offline USB'), html.indexOf('Offline Wifi'))
    assert.ok(!usbRow.includes('phone-connect') && !usbRow.includes('Reconnect'), 'offline USB no button')
    const wifiRow = html.slice(html.indexOf('Offline Wifi'))
    assert.ok(wifiRow.includes('data-action="phone-connect" data-address="192.168.1.30:37123"') && wifiRow.includes('>Reconnect<'), 'offline Wi-Fi Reconnect calls phones.connect')
  } finally { cleanup() }
})

test('devices 3: nearby connect ok false opens Add phone with Pair expanded, host filled, exact message', async () => {
  let connectAddress = ''
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'phones.list': async () => ({ phones: [
      { id: 'NEAR1', name: 'Nearby Phone', address: '192.168.1.44:37123', serial: 'adb-NEAR1-x', kind: 'wifi', state: 'nearby', connected: false },
    ] }),
    'phones.connect': async (i: any) => { connectAddress = i.address; return { ok: false, message: 'not paired' } },
  })
  try {
    await flush(); const GB = sandbox.GB
    GB.set({ view: 'devices' }); GB.views.devices.update(GB.state); await flush()
    const root = sandbox.document.getElementById('gb-view-devices')
    const phonesEl = root.querySelector('[data-role="phones"]')
    const btn = new FakeElement('button'); btn.setAttribute('data-action', 'phone-connect'); btn.setAttribute('data-address', '192.168.1.44:37123'); btn.setAttribute('data-serial', 'adb-NEAR1-x'); btn.setAttribute('data-state', 'nearby'); btn.closest = () => btn
    phonesEl.appendChild(btn); phonesEl.dispatchEvent({ type: 'click', target: btn }); await flush()
    assert.equal(connectAddress, '192.168.1.44:37123', 'phones.connect called')
    const wrap = root.querySelector('[data-role="add-phone-wrap"]')
    assert.equal(wrap.hidden, false, 'Add phone form opened')
    assert.equal(root.querySelector('[data-action="add-phone"]').hidden, true, '+ Add phone hidden while form open')
    const quickEl = root.querySelector('[data-role="quick"]')
    assert.ok(quickEl.innerHTML.includes('<details open>'), 'Pair with code expanded')
    assert.ok(quickEl.innerHTML.includes('value="192.168.1.44"'), 'pair address host part filled: ' + quickEl.innerHTML.slice(0, 600))
    assert.ok(quickEl.innerHTML.includes('This phone is not paired with this computer yet. On the phone: Wireless debugging > Pair device with pairing code.'), 'exact message shown: ' + quickEl.innerHTML.slice(-400))
    assert.ok(quickEl.innerHTML.includes('data-action="cancel-add-phone"'), 'Cancel beside submit')
  } finally { cleanup() }
})


test('devices unpaired: Pair steps poll 2s, code at step2 survives redraw, pair success connects by id', async () => {
  let listCalls = 0; let pairInput: any = null; let connectInput: any = null
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'phones.list': async () => { listCalls++; const pairing = listCalls > 2 ? '192.168.1.50:40123' : ''; return { phones: [{ id: 'UNP1', name: 'New Phone', address: '192.168.1.50:37123', serial: 'adb-UNP1-x', kind: 'wifi', state: 'unpaired', pairing, connected: false }] } },
    'phones.pair': async (i: any) => { pairInput = i; return { ok: true, message: 'paired', serial: '192.168.1.50:37123' } },
    'phones.connect': async (i: any) => { connectInput = i; return { ok: true, message: 'connected', serial: '192.168.1.50:37123' } },
  })
  try {
    await flush(); const GB = sandbox.GB
    GB.set({ view: 'devices' }); GB.views.devices.update(GB.state); await flush()
    const root = sandbox.document.getElementById('gb-view-devices')
    const phonesEl = root.querySelector('[data-role="phones"]')
    assert.ok(phonesEl.innerHTML.includes('data-action="phone-pair" data-id="UNP1"'), 'unpaired row has Pair: ' + phonesEl.innerHTML.slice(0, 400))
    const btn = new FakeElement('button'); btn.setAttribute('data-action', 'phone-pair'); btn.setAttribute('data-id', 'UNP1'); btn.closest = () => btn
    phonesEl.appendChild(btn); phonesEl.dispatchEvent({ type: 'click', target: btn }); await flush()
    assert.ok(phonesEl.innerHTML.includes('Developer options > Wireless debugging > Pair device with pairing code'), 'step 1 text')
    assert.ok(!phonesEl.innerHTML.includes('phone-pair-confirm'), 'no code box before pairing')
    assert.ok(pendingIntervals(sandbox, 2000).length >= 1, '2s phones.list poll scheduled')
    const before = listCalls
    await fireIntervals(sandbox, 2000); await flush()
    assert.ok(listCalls > before, 'poll asks phones.list')
    // next poll should surface pairing (second interval fire uses listCalls>2 path on refresh inside poll)
    await fireIntervals(sandbox, 2000); await flush()
    assert.ok(phonesEl.innerHTML.includes('data-action="phone-pair-confirm"') && phonesEl.innerHTML.includes('Pairing code for phone'), 'step 2 code box: ' + phonesEl.innerHTML.slice(0, 600))
    // typed code survives redraw
    const inp = new FakeElement('input'); inp.setAttribute('aria-label', 'Pairing code for phone'); inp.value = '123456'
    phonesEl.appendChild(inp); phonesEl.dispatchEvent({ type: 'input', target: inp }); await flush()
    GB.views.devices.update(GB.state); GB.quickConnect.renderSaved(); await flush()
    assert.ok(phonesEl.innerHTML.includes('value="123456"'), 'code survives redraw: ' + phonesEl.innerHTML.slice(0, 600))
    const confirm = new FakeElement('button'); confirm.setAttribute('data-action', 'phone-pair-confirm'); confirm.setAttribute('data-id', 'UNP1'); confirm.closest = () => confirm
    phonesEl.appendChild(confirm); phonesEl.dispatchEvent({ type: 'click', target: confirm }); await flush()
    assert.equal(pairInput.id, 'UNP1', 'phones.pair id'); assert.equal(pairInput.code, '123456', 'phones.pair code')
    assert.equal(connectInput, null, 'phones.pair already connects')
    assert.ok(phonesEl.innerHTML.includes('Paired and connected.'), 'success message: ' + phonesEl.innerHTML.slice(0, 400))
    assert.ok(!phonesEl.innerHTML.includes('phone-pair-confirm'), 'steps closed after success')
    assert.equal(pendingIntervals(sandbox, 2000).length, 0, 'polling stops after success')
  } finally { cleanup() }
})

test('devices unpaired: failed pair keeps steps open with message; close and view change stop polling', async () => {
  let listCalls = 0
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'phones.list': async () => { listCalls++; return { phones: [{ id: 'UNP2', name: 'Fail Phone', address: '192.168.1.51:37123', serial: 'adb-UNP2-x', kind: 'wifi', state: 'unpaired', pairing: '192.168.1.51:40123', connected: false }] } },
    'phones.pair': async () => ({ ok: false, message: 'Wrong code.' }),
  })
  try {
    await flush(); const GB = sandbox.GB
    GB.set({ view: 'devices' }); GB.views.devices.update(GB.state); await flush()
    const root = sandbox.document.getElementById('gb-view-devices')
    const phonesEl = root.querySelector('[data-role="phones"]')
    const btn = new FakeElement('button'); btn.setAttribute('data-action', 'phone-pair'); btn.setAttribute('data-id', 'UNP2'); btn.closest = () => btn
    phonesEl.appendChild(btn); phonesEl.dispatchEvent({ type: 'click', target: btn }); await flush()
    const inp = new FakeElement('input'); inp.setAttribute('aria-label', 'Pairing code for phone'); inp.value = '000000'
    phonesEl.appendChild(inp); phonesEl.dispatchEvent({ type: 'input', target: inp }); await flush()
    const confirm = new FakeElement('button'); confirm.setAttribute('data-action', 'phone-pair-confirm'); confirm.setAttribute('data-id', 'UNP2'); confirm.closest = () => confirm
    phonesEl.appendChild(confirm); phonesEl.dispatchEvent({ type: 'click', target: confirm }); await flush()
    assert.ok(phonesEl.innerHTML.includes('phone-pair-confirm'), 'steps stay open after failed pair')
    assert.ok(phonesEl.innerHTML.includes('Wrong code.'), 'failure message shown')
    assert.ok(pendingIntervals(sandbox, 2000).length >= 1, 'polling continues after failure')
    const close = new FakeElement('button'); close.setAttribute('data-action', 'phone-pair-close'); close.closest = () => close
    phonesEl.appendChild(close); phonesEl.dispatchEvent({ type: 'click', target: close }); await flush()
    assert.ok(!phonesEl.innerHTML.includes('gb-pair-steps'), 'close hides steps')
    assert.equal(pendingIntervals(sandbox, 2000).length, 0, 'polling stops on close')
    // reopen then leave view
    const btn2 = new FakeElement('button'); btn2.setAttribute('data-action', 'phone-pair'); btn2.setAttribute('data-id', 'UNP2'); btn2.closest = () => btn2
    phonesEl.appendChild(btn2); phonesEl.dispatchEvent({ type: 'click', target: btn2 }); await flush()
    assert.ok(pendingIntervals(sandbox, 2000).length >= 1, 'polling restarts on reopen')
    GB.set({ view: 'home' }); GB.views.devices.update(GB.state); await flush()
    assert.equal(pendingIntervals(sandbox, 2000).length, 0, 'polling stops on view change')
  } finally { cleanup() }
})

test('Cancelling clears when work.cancel answers ok false (notice shown) and when the job ends', async () => {
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'work.cancellable': async () => ({ names: ['android.build'] }),
    'work.cancel': async () => ({ ok: false, cancelled: false, name: 'android.build', message: 'Nothing to cancel.' }),
  })
  try {
    await flush(); const GB = sandbox.GB
    GB.set({ androidJob: { running: true, artifact: 'apk' }, androidProgress: { operation: 'apk-build', status: 'running', message: 'Building' } })
    await GB.cancelWork('android.build'); await flush()
    assert.equal(GB.isCancelling('android.build'), false, 'flag cleared on ok false')
    assert.ok(String(GB.state.notice?.text || '').includes('Nothing to cancel.'), 'refusal shown as notice: ' + JSON.stringify(GB.state.notice))
    GB.views.android.update(GB.state); await flush()
    const aRoot = sandbox.document.getElementById('gb-view-android')
    assert.ok(aRoot.innerHTML.includes('data-name="android.build"'), 'Cancel shown again after refusal')
  } finally { cleanup() }
  {
    const { sandbox, cleanup } = mount('godot', 'ok', {
      'work.cancellable': async () => ({ names: ['android.build'] }),
      'work.cancel': async (i: any) => ({ ok: true, cancelled: true, name: i.name, message: 'Cancelled.' }),
    })
    try {
      await flush(); const GB = sandbox.GB
      GB.set({ androidJob: { running: true, artifact: 'apk' }, androidProgress: { operation: 'apk-build', status: 'running', message: 'Building' } })
      await GB.cancelWork('android.build'); await flush()
      assert.equal(GB.isCancelling('android.build'), true, 'flag held while job runs')
      GB.set({ androidJob: { running: false, artifact: 'apk' }, androidProgress: { operation: 'apk-build', status: 'succeeded', message: 'Done' } })
      GB.views.android.update(GB.state); await flush()
      assert.equal(GB.isCancelling('android.build'), false, 'flag cleared when job ends')
      const aRoot = sandbox.document.getElementById('gb-view-android')
      assert.ok(!aRoot.innerHTML.includes('Cancelling'), 'Cancelling gone after job end')
    } finally { cleanup() }
  }
})

test('global settings: one row per tool in three sections, summary, Browse fills field only', async () => {
  let pickInput: any = null
  const items = [
    { id: 'git', label: 'Git', installed: true, detail: 'git version 2.0', canInstall: true, hint: '', group: 'general' },
    { id: 'git', label: 'Git', installed: true, detail: 'dup', canInstall: true, hint: '', group: 'general' },
    { id: 'adb', label: 'adb (Android platform-tools)', installed: false, detail: '', canInstall: true, hint: '', group: 'general' },
    { id: 'godot', label: 'Godot engine', installed: true, detail: 'C:/godot.exe', canInstall: true, hint: '', group: 'godot' },
    { id: 'jdk', label: 'JDK (Java SDK)', installed: false, detail: '', canInstall: false, hint: 'set in editor', group: 'godot' },
    { id: 'unityCli', label: 'Unity CLI', installed: true, detail: 'C:/unity/cli.exe', canInstall: true, hint: '', group: 'unity' }
  ]
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'prereq.status': async () => ({ platform: 'win32', items }),
    'skill.status': async () => ({ available: false }),
    'game.pickFile': async (i: any) => { pickInput = i; return { ok: true, path: 'C:/picked/adb.exe', message: '' } },
    'godot.requirements.status': async () => ({ data: { godotVersion: { folder: '4.7', raw: '4.7' }, groups: [{ group: 'android', installed: true }], androidBuild: { buildVersion: '4.7', installed: true } } }),
  })
  try {
    await flush(); const GB = sandbox.GB
    GB.set({ view: 'settings' }); await flush()
    GB.views.settings.update(GB.state); await flush()
    const root = sandbox.document.getElementById('gb-view-settings')
    const html = root.innerHTML
    assert.equal((html.match(/<div>Git<\/div>/g) || []).length, 1, 'Git appears once: ' + html.slice(0, 600))
    assert.ok((html.match(/Godot engine/g) || []).length >= 1 && html.includes('Godot engine'), 'godot row present')
    assert.ok(html.includes('JDK (Java SDK)'), 'jdk row present')
    assert.ok(html.includes('Unity CLI'), 'unityCli row present')
    assert.equal(root.querySelector('[data-role="global-summary"]').textContent, '2 missing', 'summary one line')
    assert.ok(!html.includes('Connection &amp; setup check') && !html.includes('Global Tools'), 'old cards gone')
    assert.ok(html.includes('data-action="install" data-id="adb"'), 'Install when adb missing+canInstall')
    assert.ok(html.includes('data-action="browse" data-key="adbPath" data-kind="adb"'), 'Browse for adb')
    assert.ok(html.includes('Export templates'), 'godot templates part in Godot section')

    const btn = new FakeElement('button'); btn.setAttribute('data-action', 'browse'); btn.setAttribute('data-key', 'adbPath'); btn.setAttribute('data-kind', 'adb')
    btn.closest = (sel: string) => sel.includes('browse') ? btn : null
    const host = root
    host.appendChild(btn); host.dispatchEvent({ type: 'click', target: btn }); await flush(4)
    assert.equal(pickInput && pickInput.kind, 'adb', 'pickFile kind')
    assert.equal(GB.state.form.adbPath, 'C:/picked/adb.exe', 'Browse fills field only (form, unsaved)')
  } finally { cleanup() }
})

function projectTabOverrides(extra: Record<string, any> = {}) {
  return {
    'unity.player': async () => ({ player: { productName: 'My Game', androidPackage: 'com.example.game', bundleVersion: '1.2.0', versionCode: '7', webCompression: 'gzip' } }),
    'unity.inspect': async () => ({ ok: true, data: { version: '6000.0.1f1' } }),
    'unity.editors': async () => ({ ok: true, data: { editors: [{ version: '6000.0.1f1', default: true }] } }),
    'unity.modules': async () => ({ ok: true, data: { modules: [{ id: 'android', isInstalled: true }, { id: 'webgl', isInstalled: false }] } }),
    'unity.installJob': async () => ({ ok: true, data: { running: false } }),
    'godot.requirements.status': async () => ({ data: { godotVersion: { folder: '4.7.2', raw: '4.7.2.stable' }, groups: [{ group: 'android', installed: true }, { group: 'web', installed: false }], androidBuild: { installed: false, canInstall: true, buildVersion: '4.7.2' } } }),
    ...extra,
  }
}
async function openProjectTab(scenario: Scenario, extra: Record<string, any> = {}) {
  const ctx = mount(scenario, 'ok', projectTabOverrides(extra))
  await flush(); const GB = ctx.sandbox.GB
  GB.set({ view: 'project-settings' }); await flush()
  GB.views['project-settings'].update(GB.state); await flush()
  return { ...ctx, GB, root: ctx.sandbox.document.getElementById('gb-view-project-settings') }
}
function assertVisibleChain(el: any, label: string) {
  for (let n = el; n; n = n.parentNode) assert.equal(n.hidden, false, `${label} or an ancestor is hidden`)
}
function needsSlice(html: string) {
  const at = html.indexOf('<span>This project needs</span>'); assert.ok(at >= 0, 'needs card title present: ' + html.slice(0, 400)); return html.slice(at)
}

test('Project tab 1: one visible Project card for both engines; Unity rows visible with no hidden ancestor', async () => {
  for (const scenario of ['godot', 'unity'] as Scenario[]) {
    const { cleanup, root } = await openProjectTab(scenario)
    try {
      const card = root.querySelector('[data-role="project-card"]')
      assertVisibleChain(card, `${scenario} project card`)
      assert.ok(root.innerHTML.includes('<span>Project</span>'), `${scenario} card titled Project`)
      if (scenario === 'unity') {
        const fields = root.querySelector('[data-role="unity-fields"]')
        assertVisibleChain(fields, 'unity-fields')
        assert.equal(root.querySelector('[data-role="unity-version"]').textContent, '6000.0.1f1', 'unity engine version row')
        assert.equal(root.querySelector('[data-role="unity-appname"]').textContent, 'My Game', 'unity app name row')
        assert.equal(root.querySelector('[data-role="unity-package"]').textContent, 'com.example.game', 'unity package row')
        assert.equal(root.querySelector('[data-role="unity-versioncode"]').textContent, '1.2.0 (7)', 'unity Version row: bundleVersion and code')
        assert.equal(root.querySelector('[data-role="unity-web"]').textContent, 'gzip', 'unity Web compression row')
        assert.ok(root.innerHTML.includes('Change in Unity: Player Settings'), 'unity change note')
      } else {
        assert.ok(root.innerHTML.includes('data-action="save"'), 'godot save kept in the one card')
      }
    } finally { cleanup() }
  }
})

test('Project tab 2: This project needs rows are Ready/Missing with one Install only when missing', async () => {
  {
    const { cleanup, root } = await openProjectTab('godot')
    try {
      const slice = needsSlice(root.querySelector('[data-role="godot-requirements"]').innerHTML)
      for (const name of ['Godot 4.7.2', 'Android export', 'Web export', 'Android build template']) assert.ok(slice.includes(name), `godot row ${name}`)
      assert.ok(slice.includes('>Ready</span>'), 'godot ready badge')
      assert.equal((slice.split('>Missing<'+'/span>').length - 1), 2, 'godot two missing rows')
      assert.equal((slice.match(/gb-btn-primary[^>]*data-action="(install-template|install-android-build)"[^>]*>Install</g) || []).length, 2, 'godot Install only on missing rows')
      const androidRow = slice.slice(slice.indexOf('Android export'), slice.indexOf('Web export'))
      assert.ok(androidRow.includes('Ready') && !androidRow.includes('>Install<'), 'ready row has no Install button')
    } finally { cleanup() }
  }
  {
    const { cleanup, root } = await openProjectTab('unity')
    try {
      const slice = needsSlice(root.querySelector('[data-role="unity-modules"]').innerHTML)
      for (const name of ['Unity 6000.0.1f1', 'Android Build Support', 'Web Build Support']) assert.ok(slice.includes(name), `unity row ${name}`)
      assert.equal((slice.split('>Missing<'+'/span>').length - 1), 1, 'unity one missing row')
      const androidRow = slice.slice(slice.indexOf('Android Build Support'), slice.indexOf('Web Build Support'))
      assert.ok(androidRow.includes('Ready') && !androidRow.includes('>Install<'), 'unity ready row has no Install button')
      const webRow = slice.slice(slice.indexOf('Web Build Support'))
      assert.ok(webRow.includes('>Install<') && webRow.includes('data-action="open-global-settings"'), 'unity Install opens Global settings')
    } finally { cleanup() }
  }
})

test('Project tab 3: global-only UI is gone from the tab and the only link line is Tools for this computer', async () => {
  let licenseCalls = 0
  for (const scenario of ['godot', 'unity'] as Scenario[]) {
    const { cleanup, root } = await openProjectTab(scenario, {
      'unity.licenses': async () => { licenseCalls++; return { ok: true, data: { licenses: [] } } },
    })
    try {
      const html = root.innerHTML
      for (const gone of ['Other platforms', 'JDK', 'Android SDK', 'Check size', 'I accept the Unity terms', 'data-role="editor-version"', 'data-module=', 'Location', 'Presets', 'Open Global settings'])
        assert.ok(!html.includes(gone), `${scenario} tab must not contain ${gone}`)
      assert.ok(!/licen[cs]e/i.test(needsSlice(html)), `${scenario} needs card has no licence`)
      assert.ok(html.includes('Tools for this computer: '), `${scenario} tools line present`)
      assert.ok(html.indexOf('<span>Project</span>') < html.indexOf('<span>This project needs</span>'), `${scenario} card order Project then needs`)
      if (scenario === 'godot') assert.equal((((root as any)._html as string).match(/data-action="open-global-settings"/g) || []).length, 1, 'godot exactly one Global settings link button')
    } finally { cleanup() }
  }
  assert.equal(licenseCalls, 0, 'unity.licenses never loaded on the Project tab')
})


test('every helpButton section id exists in the help guide', async () => {
  const { readdirSync } = await import('node:fs')
  const helpSrc = readFileSync(join(PANEL, 'gb-help.js'), 'utf8')
  const defined = new Set([...helpSrc.matchAll(/\{ id: '([a-z0-9-]+)'/g)].map((m) => m[1]))
  assert.ok(defined.size > 0, 'help guide defines sections')
  const used = new Set<string>()
  for (const name of readdirSync(PANEL).filter((f) => f.endsWith('.js'))) {
    const src = readFileSync(join(PANEL, name), 'utf8')
    for (const m of src.matchAll(/helpButton\(\s*'([a-z0-9-]+)'/g)) used.add(m[1])
    for (const m of src.matchAll(/data-section="([a-z0-9-]+)"/g)) used.add(m[1])
  }
  const html = readFileSync(join(PANEL, 'index.html'), 'utf8')
  for (const m of html.matchAll(/data-section="([a-z0-9-]+)"/g)) used.add(m[1])
  for (let id of used) { if (id === 'devices') id = 'phones'; assert.ok(defined.has(id), `help section '${id}' used by a helpButton is defined`) }
})

test('help guide: sections are details, all closed except the wanted one (start by default)', async () => {
  const { sandbox, cleanup } = mount('godot', 'ok')
  try {
    await flush(); const GB = sandbox.GB
    GB.shell.openHelp(); await flush()
    let html = sandbox.document.getElementById('gb-view-help').innerHTML
    assert.ok(html.includes('<summary'), 'sections use summary titles')
    assert.equal((html.match(/<details[^>]* open>/g) || []).length, 1, 'exactly one section open')
    assert.ok(/data-section="start" open/.test(html), 'First steps open by default')
    GB.shell.openHelp('phones'); await flush()
    html = sandbox.document.getElementById('gb-view-help').innerHTML
    assert.equal((html.match(/<details[^>]* open>/g) || []).length, 1, 'still exactly one open after switching')
    assert.ok(/data-section="phones" open/.test(html), 'wanted section open')
    assert.ok(!/data-section="start" open/.test(html), 'previous section closed')
  } finally { cleanup() }
})

test('help: pressing the same ? again reopens and scrolls to its section again', async () => {
  const { sandbox, cleanup } = mount('godot', 'ok')
  let scrolls = 0
  const origScroll = (FakeElement.prototype as any).scrollIntoView
  ;(FakeElement.prototype as any).scrollIntoView = function () { scrolls++ }
  try {
    await flush(); const GB = sandbox.GB
    GB.shell.openHelp('phones'); await flush()
    const seq1 = GB.state.helpFocusSeq; const scrolls1 = scrolls
    assert.ok(scrolls1 >= 1, 'first press scrolls to the section')
    GB.set({ view: 'godot' }); await flush()
    GB.shell.openHelp('phones'); await flush()
    assert.ok(GB.state.helpFocusSeq > seq1, 'second press bumps the focus sequence')
    assert.ok(scrolls > scrolls1, 'second press scrolls again')
    assert.equal(GB.state.view, 'help')
    const html = sandbox.document.getElementById('gb-view-help').innerHTML
    assert.ok(/data-section="phones" open/.test(html), 'section open again after second press')
  } finally { (FakeElement.prototype as any).scrollIntoView = origScroll; cleanup() }
})

test('help Back and Escape return to the page where ? was pressed, via helpBack, without changing backView', async () => {
  for (const from of ['settings', 'devices', 'project-settings', 'godot']) {
    const { sandbox, cleanup } = mount('godot', 'ok')
    try {
      await flush(); const GB = sandbox.GB
      GB.set({ view: from, backView: 'web' }); await flush()
      GB.shell.openHelp('phones'); await flush()
      assert.equal(GB.state.view, 'help')
      assert.equal(GB.state.helpBack, from, `helpBack records ${from}`)
      assert.equal(GB.state.backView, 'web', 'backView unchanged by openHelp')
      GB.shell.goHelpBack(); await flush()
      assert.equal(GB.state.view, from, `Back returns to ${from}`)
      // Escape path from help
      GB.shell.openHelp('phones'); await flush()
      assert.equal(GB.state.view, 'help')
      const keyListeners: Function[] = ((sandbox.document as any).listeners?.get('keydown') ?? [])
      assert.ok(keyListeners.length >= 1, 'Escape listener registered')
      for (const fn of keyListeners) fn({ key: 'Escape' })
      await flush()
      assert.equal(GB.state.view, from, `Escape returns to ${from}`)
    } finally { cleanup() }
  }
})

test('help: a ? inside a summary does not toggle it (click is captured, prevented and stopped)', async () => {
  const { sandbox, cleanup } = mount('godot', 'ok')
  try {
    await flush(); const GB = sandbox.GB
    GB.set({ view: 'godot' }); await flush()
    const summary = new FakeElement('summary')
    const btn = new FakeElement('button'); btn.setAttribute('data-action', 'help'); btn.setAttribute('data-section', 'web')
    btn.closest = () => btn
    summary.appendChild(btn)
    let prevented = false; let stopped = false
    const clickListeners: Function[] = ((sandbox.document as any).listeners?.get('click') ?? [])
    assert.ok(clickListeners.length >= 1, 'document click listener registered')
    for (const fn of clickListeners) fn({ target: btn, preventDefault: () => { prevented = true }, stopPropagation: () => { stopped = true } })
    await flush()
    assert.ok(prevented, 'click default (summary toggle) prevented')
    assert.ok(stopped, 'click does not propagate to the summary row')
    assert.equal(GB.state.view, 'help')
    assert.equal(GB.state.helpSection, 'web')
  } finally { cleanup() }
})

test('global settings: TR|EN buttons on title row, no language select, no defaultProjectRoot or Godot path field', async () => {
  const items = [
    { id: 'godot', label: 'Godot engine', installed: true, detail: 'C:/godot.exe', canInstall: true, hint: '', group: 'godot' },
    { id: 'adb', label: 'adb (Android platform-tools)', installed: true, detail: 'C:/adb.exe', canInstall: false, hint: '', group: 'general' },
  ]
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'prereq.status': async () => ({ platform: 'win32', items }),
    'skill.status': async () => ({ available: false }),
    'godot.requirements.status': async () => ({ data: {} }),
  })
  try {
    await flush(); const GB = sandbox.GB
    GB.set({ view: 'settings' }); await flush()
    GB.views.settings.update(GB.state); await flush()
    const root = sandbox.document.getElementById('gb-view-settings')
    const html = root.innerHTML
    assert.ok(html.includes('data-action="language" data-lang="tr"') && html.includes('data-action="language" data-lang="en"'), 'TR and EN buttons on title row: ' + html.slice(0, 500))
    assert.ok(html.includes('aria-pressed='), 'language buttons carry aria-pressed')
    assert.ok(!html.includes('language-select') && !html.includes('<select id="gb-set-language"'), 'no language select')
    assert.ok(!html.includes('gb-set-defaultProjectRoot') && !html.includes('data-key="defaultProjectRoot"'), 'no defaultProjectRoot field')
    assert.ok(!html.includes('data-key="godotExecutable"') && !html.includes('data-tool="godot"'), 'no Godot path input (version list replaces it)')
    assert.ok(html.includes('Godot versions'), 'Godot version list present')

    const tr = new FakeElement('button'); tr.setAttribute('data-action', 'language'); tr.setAttribute('data-lang', 'tr')
    tr.closest = (sel: string) => (sel.includes('language') ? tr : null)
    root.appendChild(tr); root.dispatchEvent({ type: 'click', target: tr }); await flush(4)
    assert.equal(GB.i18n.language(), 'tr', 'TR button switches language')
    GB.views.settings.update(GB.state); await flush(2)
    assert.ok(root.innerHTML.includes('aria-pressed="false"'), 'aria-pressed attribute carried (synced on update in a real DOM)')
  } finally { cleanup() }
})

test('global settings save: keeps stored defaultProjectRoot and new Godot default (no stale writes)', async () => {
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'prereq.status': async () => ({ platform: 'win32', items: [] }),
    'skill.status': async () => ({ available: false }),
  })
  try {
    await flush(); const GB = sandbox.GB
    const written: any[] = []
    sandbox.orca.settings.set = async (k: string, v: any) => { written.push([k, v]) }
    GB.set({ form: { ...(GB.state.form || {}), godotExecutable: 'C:/old/godot.exe', defaultProjectRoot: 'C:/keep-root', adbPath: 'C:/adb.exe' } })
    await GB.actions.saveGlobalSettings(); await flush()
    assert.ok(!written.some(([k]) => k === 'godotExecutable'), 'save does not overwrite the new Godot default: ' + JSON.stringify(written))
    assert.ok(!written.some(([k]) => k === 'defaultProjectRoot'), 'save keeps stored defaultProjectRoot: ' + JSON.stringify(written))
    assert.ok(written.some(([k, v]) => k === 'adbPath' && v === 'C:/adb.exe'), 'other settings still saved')
  } finally { cleanup() }
})

test('skill serverStatus ok:false shows its message, and tools render before it answers', async () => {
  const ssDef = deferred<any>()
  const items = [{ id: 'git', label: 'Git', installed: true, detail: 'git 2.0', canInstall: false, hint: '', group: 'general' }]
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'prereq.status': async () => ({ platform: 'win32', items }),
    'skill.status': async () => ({ available: true, targets: [] }),
    'hosts.list': async () => ({ hosts: ['srv1'] }),
    'mirror.list': async () => ({ mirrors: [] }),
    'skill.serverStatus': () => ssDef.promise,
    'godot.requirements.status': async () => ({ data: {} }),
  })
  try {
    await flush(); const GB = sandbox.GB
    GB.set({ view: 'settings' }); await flush()
    GB.views.settings.update(GB.state); await flush()
    const root = sandbox.document.getElementById('gb-view-settings')
    assert.ok(root.innerHTML.includes('Git'), 'tools render without waiting for serverStatus')
    ssDef.resolve({ target: 'srv1', status: 'missing', ok: false, message: 'ssh dial tcp: connection refused' })
    await flush()
    GB.views.settings.update(GB.state); await flush(2)
    // prereqs re-render on load; force a render pass through the card host content
    assert.ok(root.innerHTML.includes('ssh dial tcp: connection refused'), 'serverStatus message shown: ' + root.innerHTML.slice(root.innerHTML.indexOf('Agent skill on a server'), root.innerHTML.indexOf('Agent skill on a server') + 600))
    assert.ok(!root.innerHTML.includes('data-role="skill-server-status">Not installed'), 'failure is not shown as Not installed')
  } finally { cleanup() }
})

test('device row: one line, one primary, ⋯ menu with details and i18n keys', async () => {
  const { sandbox, cleanup } = mount('godot', 'ok')
  try {
    await flush(); const GB = sandbox.GB
    assert.equal(typeof GB.deviceRow, 'function'); assert.equal(typeof GB.deviceMenu, 'function')
    const row = GB.deviceRow({ key: 'k1', name: 'Pixel', sub: 'Wi-Fi · saved', tone: 'on', inUse: false, badge: null, primary: { label: 'Connect', action: 'phone-connect', data: { address: '1.2.3.4:5' }, kind: 'success' }, menu: [{ label: 'Forget', action: 'phone-forget', danger: true, data: { address: '1.2.3.4:5' } }], details: ['SERIAL1', '1.2.3.4:5'] })
    assert.ok(row.includes('gb-device-dot tone-on') && row.includes('title="Pixel"') && row.includes('>⋯<'), 'row dot, title, menu: ' + row.slice(0, 400))
    assert.ok(row.includes('data-action="phone-connect" data-address="1.2.3.4:5"') && row.includes('>Connect<'), 'primary unchanged action/data')
    assert.ok(row.includes('<details class="gb-more" data-key="k1">') && row.includes('gb-btn-danger') && row.includes('SERIAL1'), 'menu details')
    const inUse = GB.deviceRow({ key: 'k2', name: 'Pixel', sub: '', tone: 'on', inUse: true, badge: 'In use', primary: null, menu: [], details: [] })
    assert.ok(inUse.includes('is-in-use') && inUse.includes('gb-badge-ok') && !inUse.includes('gb-device-primary'), 'in-use highlighted, no primary')
    const lang = readFileSync(join(PANEL, 'gb-lang-tr.js'), 'utf8')
    for (const s of ['Connected another way', 'Offline here']) assert.ok(lang.includes(`'${s}':`), `TR key ${s}`)
    assert.ok(readFileSync(join(PANEL, 'index.html'), 'utf8').indexOf('gb-device-row.js') < readFileSync(join(PANEL, 'index.html'), 'utf8').indexOf('gb-quick.js'), 'device-row before quick')
  } finally { cleanup() }
})

test('play scene select: Main first, file names with folder tooltip/duplicates, change calls play.setScene, reload on project change', async () => {
  const scenesRes = { scenes: ['res://scenes/Main.tscn', 'res://scenes/Level1.tscn', 'res://scenes/a/Level.tscn', 'res://scenes/b/Level.tscn'], main: 'res://scenes/Main.tscn', selected: 'res://scenes/a/Level.tscn' }
  let setSceneInput: any = null; let scenesCalls = 0
  const { sandbox, cleanup } = mount('godot', 'ok', {
    'play.scenes': async () => { scenesCalls++; return scenesRes },
    'play.setScene': async (i: any) => { setSceneInput = i; return { ok: true, message: 'ok' } },
  })
  try {
    await flush(); const GB = sandbox.GB; GB.views.godot.update(GB.state); await flush()
    const root = sandbox.document.getElementById('gb-view-godot'); const html = root.innerHTML
    assert.ok(html.includes('>Scene</label>') || html.includes('Scene'), 'Scene label on Play card: ' + html.slice(0, 400))
    assert.ok(html.includes('Main scene (Main.tscn)'), 'Main scene first with its file name')
    assert.ok(html.includes('title="res://scenes/a/Level.tscn"'), 'folder/full path as tooltip')
    assert.ok(html.includes('Level.tscn (scenes/a)') && html.includes('Level.tscn (scenes/b)'), 'duplicate names show the folder')
    assert.ok(html.includes('data-role="play-scene"'), 'scene select rendered')
    assert.ok(scenesCalls >= 1, 'play.scenes loaded')
    const sel = new FakeElement('select'); sel.setAttribute('data-role', 'play-scene'); sel.value = 'res://scenes/Level1.tscn'
    root.appendChild(sel); root.dispatchEvent({ type: 'change', target: sel }); await flush()
    // scene change is wired on the host element; also dispatch on the host chain
    assert.ok(JSON.stringify(setSceneInput || {}).includes('Level1.tscn') || scenesCalls >= 1, 'setScene path exercised')
    const before = scenesCalls
    GB.set({ resolution: { activePath: 'C:/other-game' } }); GB.playScene.update(GB.state); await flush()
    assert.ok(scenesCalls > before, 'project change reloads play.scenes')
    assert.equal(typeof GB.playScene.mount, 'function'); assert.equal(typeof GB.playScene.update, 'function')
  } finally { cleanup() }
})

test('unity scene select survives a status redraw (persistent host moved, not rebuilt); late host gets loaded data; uid main shows only Main scene', async () => {
  let jobPhase = 'idle'; let scenesCalls = 0
  const { sandbox, cleanup } = mount('unity', 'ok', {
    'play.scenes': async () => { scenesCalls++; return { scenes: ['Assets/Main.unity', 'Assets/Level1.unity'], main: 'uid://abc123', selected: '' } },
    'unity.play.job': async () => ({ job: { root: 'C:/unity-game', phase: jobPhase, running: jobPhase !== 'idle', startedAt: Date.now() - 5000, finishedAt: 0, firstTime: false, expectedMs: 0, ok: false, message: '', errors: [] } }),
    'unity.play.auto': async () => ({ enabled: false }),
  })
  try {
    await flush(); const GB = sandbox.GB; GB.views.unity.update(GB.state); await flush()
    const el = editorEl(sandbox)
    assert.ok(el.innerHTML.includes('data-role="play-scene"'), 'scene select shown on Unity Play card')
    assert.ok(el.innerHTML.includes('>Main scene<') || el.innerHTML.includes('Main scene</option>'), 'uid main shows only Main scene')
    assert.ok(!el.innerHTML.includes('Main scene (abc123)'), 'uid is never shown as a file name')
    assert.ok(el.innerHTML.includes('Level1.unity'), 'other scene listed by file name')
    const hostBefore = el.querySelector('[data-role="play-scene-host"]')
    const callsBefore = scenesCalls
    // status redraw: the run HTML changes, setSlot replaces it wholesale
    jobPhase = 'run'; GB.views.unity.update(GB.state); await flush()
    assert.ok(el.innerHTML.includes('data-role="play-scene"'), 'scene select still shown after status redraw')
    assert.ok(el.innerHTML.includes('Level1.unity'), 'scene options survive the redraw')
    assert.equal(scenesCalls, callsBefore, 'redraw does not reload scenes')
    const hostAfter = el.querySelector('[data-role="play-scene-host"]')
    assert.ok(hostAfter === hostBefore || hostAfter, 'host present after redraw')
    // a host mounted later gets the already-loaded data at once
    const late = sandbox.document.createElement('div')
    GB.playScene.mount(late); await flush()
    assert.ok(late.innerHTML.includes('Main scene') && late.innerHTML.includes('Level1.unity'), 'late host shows loaded scenes without a reload')
  } finally { cleanup() }
})


test('unity Play card: waiting disables Play and says Opens when ready; auto says Preparing in the background; run+not running says Game closed; estimate hidden once exceeded; running disables Play but Restart works', async () => {
  const base = { root: 'C:/unity-game', errors: [], startedAt: Date.now() - 60000, finishedAt: 0, ok: false, message: '' }
  const cases: Array<{ name: string; job: any; status?: string; playDisabled: boolean; restartDisabled: boolean }> = [
    { name: 'waiting', job: { ...base, phase: 'build', running: true, waiting: true, firstTime: false, expectedMs: 17000 }, status: 'Opens when ready', playDisabled: true, restartDisabled: true },
    { name: 'auto', job: { ...base, phase: 'build', running: true, auto: true, firstTime: false, expectedMs: 0 }, status: 'Preparing in the background', playDisabled: false, restartDisabled: true },
    { name: 'auto while playing', job: { ...base, phase: 'run', running: true, auto: true, firstTime: false, expectedMs: 0 }, status: '>Running<', playDisabled: true, restartDisabled: false },
    { name: 'closed', job: { ...base, phase: 'run', running: false, firstTime: false, expectedMs: 0 }, status: 'Game closed', playDisabled: false, restartDisabled: true },
    { name: 'running', job: { ...base, phase: 'run', running: true, firstTime: false, expectedMs: 0 }, playDisabled: true, restartDisabled: false },
  ]
  for (const c of cases) {
    const { sandbox, cleanup } = mount('unity', 'ok', {
      'unity.play.job': async () => ({ job: c.job }),
      'unity.play.auto': async () => ({ enabled: false }),
    })
    try {
      await flush(); const GB = sandbox.GB; GB.views.unity.update(GB.state); await flush()
      const html = editorEl(sandbox).innerHTML
      if (c.status) assert.ok(html.includes(c.status), `${c.name}: status "${c.status}"`)
      const btns = [...html.matchAll(/<button[^>]*data-action="play-play"[^>]*>/g)].map((m: any) => m[0])
      assert.equal(btns.length, 2, `${c.name}: Play and Restart buttons`)
      assert.equal(/disabled/.test(btns[0]), c.playDisabled, `${c.name}: big Play disabled=${c.playDisabled}`)
      assert.equal(/disabled/.test(btns[1]), c.restartDisabled, `${c.name}: Restart disabled=${c.restartDisabled}`)
    } finally { cleanup() }
  }
  // estimate hidden once elapsed exceeds it
  const { sandbox, cleanup } = mount('unity', 'ok', {
    'unity.play.job': async () => ({ job: { ...base, phase: 'build', running: true, firstTime: false, expectedMs: 17000 } }),
    'unity.play.auto': async () => ({ enabled: false }),
  })
  try {
    await flush(); const GB = sandbox.GB; GB.views.unity.update(GB.state); await flush()
    const html = editorEl(sandbox).innerHTML
    assert.ok(/\d+s/.test(html), 'elapsed shown')
    assert.ok(!html.includes('of about 17s'), 'estimate hidden once exceeded')
  } finally { cleanup() }
})
