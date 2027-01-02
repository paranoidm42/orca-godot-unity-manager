import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as vm from 'node:vm'

class El {
  tagName: string; parentNode: any = null; children: El[] = []; nodeType = 1
  dataset: Record<string, string> = {}; attributes = new Map<string, string>()
  className = ''; _text = ''; value = ''; disabled = false; hidden = false; selected = false
  title = ''; type = ''; style: Record<string, string> = {}; __rect: any = null; scrollHeight = 0
  listeners = new Map<string, Function[]>()
  classList = {
    _s: new Set<string>(),
    add: (c: string) => { this.classList._s.add(c) },
    remove: (c: string) => { this.classList._s.delete(c) },
    contains: (c: string) => this.classList._s.has(c) || this.className.split(/\s+/).includes(c),
    toggle: (c: string, on?: boolean) => { on ? this.classList._s.add(c) : this.classList._s.delete(c) },
  }
  constructor(tag = 'div') { this.tagName = tag.toUpperCase() }
  get childNodes() { return this.children }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join('') }
  set textContent(v: any) { this._text = v == null ? '' : String(v); this.children = [] }
  setAttribute(k: string, v: any) { this.attributes.set(k, String(v)); if (k === 'hidden') this.hidden = true; if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_: string, c: string) => c.toUpperCase())] = String(v) }
  getAttribute(k: string) { return this.attributes.get(k) ?? (k === 'hidden' && this.hidden ? '' : null) }
  hasAttribute(k: string) { return this.attributes.has(k) || (k === 'hidden' && this.hidden) }
  removeAttribute(k: string) { this.attributes.delete(k); if (k === 'hidden') this.hidden = false }
  appendChild(c: any) { if (c.parentNode) c.parentNode.children = c.parentNode.children.filter((x: any) => x !== c); c.parentNode = this; this.children.push(c); return c }
  append(...cs: any[]) { cs.forEach((c) => this.appendChild(c)) }
  insertBefore(c: any, ref: any) { const i = this.children.indexOf(ref); c.parentNode = this; if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); return c }
  replaceChildren(...cs: any[]) { this.children = []; cs.forEach((c) => this.appendChild(c)) }
  addEventListener(t: string, f: Function) { const a = this.listeners.get(t) ?? []; a.push(f); this.listeners.set(t, a) }
  removeEventListener() {}
  dispatchEvent(e: any) { (this.listeners.get(e.type ?? 'click') ?? []).slice().forEach((f) => f({ preventDefault() {}, stopPropagation() {}, target: this, ...e })); return true }
  click() { this.dispatchEvent({ type: 'click' }) }
  focus() { (this as any)._focused = true }
  blur() {}
  contains(o: any): boolean { if (o === this) return true; return this.children.some((c) => c === o || c.contains?.(o)) }
  getBoundingClientRect() { return this.__rect ?? { top: 0, bottom: 40, left: 0, right: 120, width: 120, height: 32 } }
  get options() { return this.children.filter((c) => c.tagName === 'OPTION') }
}

class FakeObserver {
  static instances: FakeObserver[] = []
  cb: any; root: any = null; opts: any = null
  constructor(cb: any) { this.cb = cb; FakeObserver.instances.push(this) }
  observe(r: any, o: any) { this.root = r; this.opts = o }
  disconnect() {}
  fire(ms: any[] = [{ type: 'childList', target: this.root }]) { this.cb(ms) }
}

function option(value: string, label: string, extra: Record<string, string> = {}, selected = false) {
  const o = new El('option'); o.value = value; o.textContent = label; o.selected = selected
  for (const [k, v] of Object.entries(extra)) o.setAttribute(k, v)
  if (selected) o.setAttribute('selected', '')
  return o
}

function build() {
  FakeObserver.instances = []
  const root = new El('div'); root.setAttribute('id', 'gb-root')
  const docListeners = new Map<string, Function[]>()
  const byId = new Map<string, El>([['gb-root', root]])
  const document: any = {
    body: new El('body'), documentElement: new El('html'), activeElement: null,
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (t: string) => new El(t),
    addEventListener: (t: string, f: Function) => { const a = docListeners.get(t) ?? []; a.push(f); docListeners.set(t, a) },
    removeEventListener() {},
    __fire: (t: string, e: any) => (docListeners.get(t) ?? []).forEach((f) => f(e)),
    __byId: byId,
  }
  document.body.appendChild(root)
  const sandbox: any = {
    console, document, MutationObserver: FakeObserver,
    Event: class { type: string; bubbles: boolean; constructor(t: string, o: any = {}) { this.type = t; this.bubbles = !!o.bubbles } },
    innerHeight: 600, addEventListener() {}, removeEventListener() {},
    navigator: {},
  }
  sandbox.window = sandbox; sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(readFileSync(join(process.cwd(), 'panel/gb-select.js'), 'utf8'), sandbox, { filename: 'gb-select.js' })
  return { sandbox, GB: sandbox.GB, root, document }
}

function findAll(el: El, pred: (e: El) => boolean, out: El[] = []): El[] {
  if (pred(el)) out.push(el)
  el.children.forEach((c) => findAll(c, pred, out))
  return out
}
const byClass = (el: El, cls: string) => findAll(el, (e) => e.classList.contains(cls) || e.className.split(/\s+/).includes(cls))

test('GB.select mirrors a select: native kept, label+tooltip, tick, choose fires change and closes', () => {
  const { GB, root } = build()
  const sel = new El('select'); sel.className = 'gb-select'; sel.setAttribute('data-role', 'branch')
  sel.append(option('main', 'main'))
  sel.append(option('very-long-branch-name-that-goes-on', 'very-long-branch-name-that-goes-on', {}, true))
  sel.value = 'very-long-branch-name-that-goes-on'
  root.appendChild(sel)
  GB.select.init(root)
  assert.equal(sel.parentNode.classList.contains('gb-selwrap') || String(sel.parentNode.className).includes('gb-selwrap'), true, 'native moved into wrapper')
  assert.equal(sel.getAttribute('data-role'), 'branch', 'data-role kept on native')
  const entry = GB.select.entryFor(sel); assert.ok(entry, 'entry registered')
  assert.equal(entry.button.textContent.includes('very-long-branch'), true, 'mirror shows selected label')
  assert.equal(entry.button.title, 'very-long-branch-name-that-goes-on', 'long name tooltip')
  let changes = 0; sel.addEventListener('change', () => { changes++ })
  entry.button.click()
  assert.equal(GB.select.isOpen(sel), true, 'opens on button click')
  assert.equal(entry.list.hidden, false)
  const rows = byClass(entry.list, 'gb-selopt')
  assert.equal(rows.length, 2)
  assert.ok(rows[1].textContent.includes('✓'), 'tick on chosen row')
  rows[0].click()
  assert.equal(sel.value, 'main', 'native value set')
  assert.equal(changes, 1, 'change fired on native')
  assert.equal(GB.select.isOpen(sel), false, 'closed after choose')
  assert.ok(entry.button.textContent.includes('main'))
})

test('disabled select does not open; datalist input mirrors options and free value', () => {
  const { GB, root, document } = build()
  const sel = new El('select'); sel.disabled = true; sel.append(option('a', 'A', {}, true)); sel.value = 'a'
  root.appendChild(sel)
  const dl = document.createElement('datalist'); dl.setAttribute('id', 'hosts'); dl.append(option('srv1', 'srv1')); dl.append(option('srv2', 'srv2'))
  root.appendChild(dl); document.__byId.set('hosts', dl)
  const input = new El('input'); input.setAttribute('list', 'hosts'); input.value = 'srv1'
  root.appendChild(input)
  GB.select.init(root)
  const selEntry = GB.select.entryFor(sel); assert.ok(selEntry); assert.equal(selEntry.button.disabled, true)
  selEntry.button.click(); assert.equal(GB.select.isOpen(sel), false, 'disabled stays closed')
  const inEntry = GB.select.entryFor(input); assert.ok(inEntry, 'datalist input wrapped')
  assert.equal(input.parentNode.classList.contains('gb-selwrap') || String(input.parentNode.className).includes('gb-selwrap'), true)
  let inputs = 0; input.addEventListener('input', () => { inputs++ })
  inEntry.button.click(); assert.equal(GB.select.isOpen(input), true)
  const rows = byClass(inEntry.list, 'gb-selopt'); assert.equal(rows.length, 2, 'datalist rows')
  rows[1].click(); assert.equal(input.value, 'srv2'); assert.ok(inputs >= 1, 'input event fired')
})

test('options changed while open rebuild the open list; redrawn fields attach via observer', () => {
  const { GB, root } = build()
  const sel = new El('select'); sel.append(option('a', 'A', {}, true)); sel.value = 'a'; root.appendChild(sel)
  GB.select.init(root)
  const entry = GB.select.entryFor(sel); entry.button.click()
  assert.equal(byClass(entry.list, 'gb-selopt').length, 1)
  sel.append(option('b', 'B'))
  FakeObserver.instances[0].fire([{ type: 'childList', target: sel }])
  assert.equal(GB.select.isOpen(sel), true, 'still open')
  assert.equal(byClass(entry.list, 'gb-selopt').length, 2, 'new option appears without reopening')
  // redraw: brand new fields appear
  const sel2 = new El('select'); sel2.append(option('x', 'X', {}, true)); sel2.value = 'x'; root.appendChild(sel2)
  FakeObserver.instances[0].fire()
  assert.ok(GB.select.entryFor(sel2), 'new field attached after redraw')
  assert.equal(GB.select.entryFor(sel2).button.textContent.includes('X'), true)
})

test('data-no-i18n option marks mirror and row; keyboard chooses; outside click closes', () => {
  const { GB, root, document } = build()
  const sel = new El('select')
  sel.append(option('path', 'C:/some/path', { 'data-no-i18n': '' }, true)); sel.append(option('other', 'Other')); sel.value = 'path'
  root.appendChild(sel)
  GB.select.init(root)
  const entry = GB.select.entryFor(sel)
  assert.ok(entry.button.hasAttribute('data-no-i18n'), 'button marked no-i18n for selected path')
  entry.button.click()
  const rows = byClass(entry.list, 'gb-selopt')
  assert.ok(rows[0].hasAttribute('data-no-i18n'), 'row marked no-i18n')
  rows[0].dispatchEvent({ type: 'click' })
  // keyboard: reopen, ArrowDown, Enter
  entry.button.dispatchEvent({ type: 'keydown', key: 'ArrowDown' })
  assert.equal(GB.select.isOpen(sel), true, 'ArrowDown opens')
  entry.button.dispatchEvent({ type: 'keydown', key: 'ArrowDown' })
  entry.button.dispatchEvent({ type: 'keydown', key: 'Enter' })
  assert.equal(sel.value, 'other', 'keyboard Enter chooses active row')
  entry.button.click(); assert.equal(GB.select.isOpen(sel), true)
  document.__fire('pointerdown', { target: new El('div') })
  assert.equal(GB.select.isOpen(sel), false, 'outside press closes')
})

test('CSS hides every wrapped select, not only .gb-select', () => {
  const css = readFileSync(join(process.cwd(), 'panel/styles.css'), 'utf8')
  assert.ok(css.includes('.gb-selwrap.is-select > select {'), 'wrapped select hidden regardless of class')
  assert.ok(!css.includes('.gb-selwrap.is-select > select.gb-select'), 'old class-restricted rule gone')
})

test('programmatic value assignment syncs label and tick without an event', () => {
  const { GB, root } = build()
  const sel = new El('select'); sel.append(option('a', 'Alpha', {}, true)); sel.append(option('b', 'Beta')); sel.value = 'a'
  root.appendChild(sel); GB.select.init(root)
  const entry = GB.select.entryFor(sel)
  assert.ok(entry.button.textContent.includes('Alpha'))
  sel.value = 'b'
  assert.ok(entry.button.textContent.includes('Beta'), 'label follows assignment: ' + entry.button.textContent)
  assert.equal(entry.button.title, 'Beta')
})

test('mutations without fields are ignored; unchanged options do not rebuild an open list', () => {
  const { GB, root } = build()
  const sel = new El('select'); sel.append(option('a', 'A', {}, true)); sel.append(option('b', 'B')); sel.value = 'a'
  const log = new El('div'); root.appendChild(log); root.appendChild(sel)
  GB.select.init(root)
  const entry = GB.select.entryFor(sel); entry.button.click()
  const rowsBefore = byClass(entry.list, 'gb-selopt').slice()
  const line = new El('#text'); line.nodeType = 3; line.textContent = 'a new log line'; line.parentNode = log; log.appendChild(line)
  FakeObserver.instances[0].fire([{ type: 'childList', target: log, addedNodes: [line] }])
  assert.deepEqual(byClass(entry.list, 'gb-selopt'), rowsBefore, 'log line does not rebuild rows')
  FakeObserver.instances[0].fire([{ type: 'childList', target: sel, addedNodes: [] }])
  assert.deepEqual(byClass(entry.list, 'gb-selopt'), rowsBefore, 'unchanged options do not rebuild rows')
  sel.append(option('c', 'C'))
  FakeObserver.instances[0].fire([{ type: 'childList', target: sel, addedNodes: [sel.children[sel.children.length - 1]] }])
  assert.equal(byClass(entry.list, 'gb-selopt').length, 3, 'changed options rebuild')
})

test('opening focuses the native select (no aria-hidden) and its keys work incl. Space', () => {
  const { GB, root } = build()
  const sel = new El('select'); sel.append(option('a', 'A', {}, true)); sel.append(option('b', 'B')); sel.value = 'a'
  root.appendChild(sel); GB.select.init(root)
  assert.equal(sel.hasAttribute('aria-hidden'), false, 'native not aria-hidden')
  const entry = GB.select.entryFor(sel)
  sel.dispatchEvent({ type: 'keydown', key: ' ' })
  assert.equal(GB.select.isOpen(sel), true, 'Space on native opens')
  assert.equal((sel as any)._focused, true, 'native focused while open')
  sel.dispatchEvent({ type: 'keydown', key: 'ArrowDown' })
  sel.dispatchEvent({ type: 'keydown', key: 'Enter' })
  assert.equal(sel.value, 'b', 'native Enter chooses')
})

test('select with no options hides the arrow button until options arrive', () => {
  const { GB, root } = build()
  const sel = new El('select'); root.appendChild(sel); GB.select.init(root)
  const entry = GB.select.entryFor(sel)
  assert.equal(entry.button.hidden, true, 'button hidden with no options')
  sel.append(option('a', 'A', {}, true)); sel.value = 'a'
  GB.select.refresh(root)
  assert.equal(entry.button.hidden, false, 'button shown once options exist')
  assert.ok(entry.button.textContent.includes('A'))
})

test('list wider than a narrow field aligns right near the panel edge; 14px SVG chevron', () => {
  const { GB, root, sandbox } = build(); sandbox.innerWidth = 300
  const sel = new El('select'); sel.append(option('a', 'A', {}, true)); sel.value = 'a'; root.appendChild(sel)
  root.__rect = { top: 0, bottom: 600, left: 0, right: 300, width: 300, height: 600 }
  GB.select.init(root)
  const entry = GB.select.entryFor(sel)
  assert.ok(String((entry.button.children[1] as any).innerHTML).includes('width="14"'), 'chevron is a 14px SVG')
  entry.wrap.__rect = { top: 10, bottom: 42, left: 220, right: 300, width: 80, height: 32 }
  entry.button.click()
  assert.equal(entry.list.style.left, '-168px', 'list (240 wide) ends 8 px before the panel edge')
})

test('text typed into a datalist input is read back, not the last assigned value', () => {
  class FakeInput { get value() { return (this as any).typed } set value(v: string) { (this as any).typed = v } }
  const { GB, root, sandbox } = build()
  sandbox.HTMLInputElement = FakeInput
  const input = new El('input'); input.setAttribute('list', 'none'); input.value = 'old'; root.appendChild(input)
  GB.select.init(root)
  ;(input as any).typed = 'typed by hand'
  assert.equal(input.value, 'typed by hand')
})

test('aria-label is copied to the mirror button', () => {
  const { GB, root } = build()
  const sel = new El('select'); sel.setAttribute('aria-label', 'Branch'); sel.append(option('a', 'A', {}, true)); sel.value = 'a'
  root.appendChild(sel); GB.select.init(root)
  assert.equal(GB.select.entryFor(sel).button.getAttribute('aria-label'), 'Branch')
})

test('last field near the bottom opens upward', () => {
  const { GB, root } = build()
  const sel = new El('select')
  for (let i = 0; i < 5; i++) sel.append(option('v' + i, 'Option ' + i, {}, i === 0))
  sel.value = 'v0'; root.appendChild(sel)
  GB.select.init(root)
  const entry = GB.select.entryFor(sel)
  entry.wrap.__rect = { top: 520, bottom: 552, left: 0, right: 160, width: 160, height: 32 }
  entry.button.click()
  assert.equal(GB.select.isOpen(sel), true)
  assert.ok(entry.wrap.classList.contains('is-up'), 'opens upward near bottom: ' + entry.wrap.className)
})

test('over 12 options shows a search box on top and filters rows', () => {
  const { GB, root } = build()
  const sel = new El('select')
  for (let i = 0; i < 15; i++) sel.append(option('v' + i, i === 3 ? 'Boss level' : 'Option ' + i, {}, i === 0))
  sel.value = 'v0'; root.appendChild(sel); GB.select.init(root)
  const entry = GB.select.entryFor(sel)
  entry.button.click()
  assert.equal(GB.select.isOpen(sel), true)
  const box = entry.searchBox || findAll(entry.list, (e) => e.tagName === 'INPUT')[0]
  assert.ok(box, 'search box present over 12 options')
  assert.equal(entry.list.children[0].children[0], box, 'search box is on top of the list')
  box.value = 'boss'; box.dispatchEvent({ type: 'input' })
  const rows = byClass(entry.list, 'gb-selopt')
  const visible = rows.filter((r: any) => !r.hidden)
  assert.equal(visible.length, 1, 'only matching row stays visible')
  assert.ok(visible[0].textContent.includes('Boss level'))
  visible[0].click()
  assert.equal(sel.value, 'v3', 'filtered row chooses its value')
})

test('12 or fewer options has no search box', () => {
  const { GB, root } = build()
  const sel = new El('select')
  for (let i = 0; i < 12; i++) sel.append(option('v' + i, 'Option ' + i, {}, i === 0))
  sel.value = 'v0'; root.appendChild(sel); GB.select.init(root)
  const entry = GB.select.entryFor(sel); entry.button.click()
  assert.equal(entry.searchBox, null, 'no search box at 12 options')
  assert.equal(byClass(entry.list, 'gb-selopt').length, 12)
})
