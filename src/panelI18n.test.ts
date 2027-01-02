import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as vm from 'node:vm'

const PANEL = join(process.cwd(), 'panel')

// Minimal DOM with real text nodes so the observer engine can be exercised.
type Obs = { cb: (m: any[]) => void; root: any; queue: any[] }
const observers: Obs[] = []
function notify(target: any, mutation: any) {
  for (const o of observers) {
    if (o.root && (o.root === target || (typeof o.root.contains === 'function' && o.root.contains(target)))) o.queue.push(mutation)
  }
}
function flushObservers(max = 100) {
  for (let round = 0; round < max; round++) {
    let any = false
    for (const o of observers.splice(0)) {
      // re-register after splice-out handling below via keep list
      observers.push(o)
      if (o.queue.length) { any = true; const q = o.queue; o.queue = []; o.cb(q) }
    }
    if (!any) return round
  }
  throw new Error('observer loop did not settle')
}

class El {
  nodeType = 1
  tagName: string
  childNodes: any[] = []
  parentNode: any = null
  attributes = new Map<string, string>()
  dataset: Record<string, string> = {}
  value = ''
  constructor(tag = 'div') { this.tagName = tag.toUpperCase() }
  get classList() {
    const self = this
    const list = () => (self.attributes.get('class') || '').split(/\s+/).filter(Boolean)
    return { contains: (c: string) => list().includes(c), toggle() {}, add() {}, remove() {} }
  }
  get textContent() { return this.childNodes.map((c) => c.textContent).join('') }
  set textContent(v: any) {
    const text = v == null ? '' : String(v)
    for (const c of this.childNodes) c.parentNode = null
    this.childNodes = []
    if (text) { const t = new TextNode(text); t.parentNode = this; this.childNodes.push(t) }
    notify(this, { type: 'childList', target: this, addedNodes: this.childNodes.slice() })
  }
  setAttribute(k: string, v: any) { this.attributes.set(k, String(v)); notify(this, { type: 'attributes', target: this, attributeName: k }) }
  getAttribute(k: string) { return this.attributes.has(k) ? this.attributes.get(k)! : null }
  hasAttribute(k: string) { return this.attributes.has(k) }
  removeAttribute(k: string) { this.attributes.delete(k) }
  appendChild(c: any) { c.parentNode = this; this.childNodes.push(c); notify(c, { type: 'childList', target: this, addedNodes: [c] }); return c }
  contains(o: any) { if (o === this) return true; return this.childNodes.some((c) => c === o || (c.nodeType === 1 && c.contains(o))) }
}
class TextNode {
  nodeType = 3
  parentNode: any = null
  private _text: string
  constructor(t = '') { this._text = String(t) }
  get textContent() { return this._text }
  set textContent(v: any) { this._text = v == null ? '' : String(v); notify(this, { type: 'characterData', target: this }) }
}
class FakeMO {
  private obs: Obs
  constructor(cb: (m: any[]) => void) { this.obs = { cb, root: null, queue: [] }; observers.push(this.obs) }
  observe(root: any) { this.obs.root = root }
  disconnect() { this.obs.root = null; this.obs.queue = [] }
}

function setup() {
  observers.length = 0
  const documentElement = new El('html')
  const root = new El('div'); root.setAttribute('id', 'gb-root')
  const body = new El('body'); body.appendChild(root)
  const document: any = {
    documentElement, body, activeElement: null,
    getElementById: (id: string) => (id === 'gb-root' ? root : null),
    createElement: (t: string) => new El(t),
    createTextNode: (t: string) => new TextNode(t),
    addEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
  }
  const stored: Record<string, any> = {}
  const sandbox: Record<string, any> = {
    console, document, navigator: { language: 'en-US' },
    MutationObserver: FakeMO,
    requestAnimationFrame: (cb: any) => { cb(); return 1 },
    setTimeout, clearTimeout, setInterval, clearInterval,
    orca: { storage: { get: async (k: string) => stored[k] ?? null, set: async (k: string, v: any) => { stored[k] = v } }, plugin: { request: async () => ({}) } },
  }
  sandbox.window = sandbox; sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  for (const f of ['gb-core.js', 'gb-lang-tr.js', 'gb-i18n.js']) {
    vm.runInContext(readFileSync(join(PANEL, f), 'utf8'), sandbox, { filename: f })
    if (f === 'gb-lang-tr.js') {
      // Engine tests use their own small dictionary, not the real Turkish one.
      sandbox.GB.languages.tr = {
        exact: {
          Play: 'Oynat', Stop: 'Durdur', 'Global settings': 'Genel ayarlar', Help: 'Yardım', 'no project': 'proje yok', English: 'English', 'Türkçe': 'Türkçe',
        },
        patterns: [
          [/^(\d+) missing$/, '$1 eksik'],
          [/^(\d+) device\(s\)$/, '$1 cihaz'],
        ],
      }
    }
  }
  return { sandbox, GB: sandbox.GB, root, document, stored }
}

function el(tag: string, text?: string, attrs: Record<string, string> = {}, cls = '') {
  const e = new El(tag)
  if (cls) e.setAttribute('class', cls)
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
  if (text != null) e.appendChild(new TextNode(text))
  return e
}

test('translates text and attributes, spaces kept, en restores originals', () => {
  const { GB, root, document } = setup()
  const span = el('span', '  Play  ')
  const btn = el('button', 'Stop', { title: 'Global settings', 'aria-label': 'Help', placeholder: '' })
  root.appendChild(span); root.appendChild(btn)
  GB.i18n.init(root)
  assert.equal(GB.i18n.language(), 'en')
  GB.i18n.setLanguage('tr')
  flushObservers()
  assert.equal(span.childNodes[0].textContent, '  Oynat  ')
  assert.equal(btn.childNodes[0].textContent, 'Durdur')
  assert.equal(btn.getAttribute('title'), 'Genel ayarlar')
  assert.equal(btn.getAttribute('aria-label'), 'Yardım')
  assert.equal(document.documentElement.getAttribute('lang'), 'tr')
  GB.i18n.setLanguage('en')
  flushObservers()
  assert.equal(span.childNodes[0].textContent, '  Play  ')
  assert.equal(btn.getAttribute('title'), 'Global settings')
  assert.equal(document.documentElement.getAttribute('lang'), 'en')
})

test('skipped areas stay untouched', () => {
  const { GB, root } = setup()
  const pre = el('pre', 'Play')
  const mono = el('span', 'Play', {}, 'gb-mono')
  const consoleBody = el('div', 'Play', {}, 'gb-console-body')
  const named = el('span', 'Play', { 'data-no-i18n': '' })
  const input = el('input'); input.value = 'Play'; input.setAttribute('placeholder', 'Play')
  for (const n of [pre, mono, consoleBody, named, input]) root.appendChild(n)
  GB.i18n.init(root); GB.i18n.setLanguage('tr'); flushObservers()
  assert.equal(pre.childNodes[0].textContent, 'Play')
  assert.equal(mono.childNodes[0].textContent, 'Play')
  assert.equal(consoleBody.childNodes[0].textContent, 'Play')
  assert.equal(named.childNodes[0].textContent, 'Play')
  assert.equal((input as any).value, 'Play', 'input value never translated')
  assert.equal(input.getAttribute('placeholder'), 'Oynat', 'input placeholder still translates')
})

test('changed placeholder/title/text after translation is a new original, not restored over', () => {
  const { GB, root } = setup()
  const input = el('input'); input.setAttribute('placeholder', 'Not detected')
  const titled = el('span', 'Play', { title: 'Play' })
  const text = el('span', 'Play')
  root.appendChild(input); root.appendChild(titled); root.appendChild(text)
  GB.i18n.init(root); GB.i18n.setLanguage('tr'); flushObservers()
  assert.equal(input.getAttribute('placeholder'), 'Not detected')
  assert.equal(titled.getAttribute('title'), 'Oynat')
  assert.equal(text.childNodes[0].textContent, 'Oynat')

  input.setAttribute('placeholder', 'C:/adb.exe'); flushObservers()
  assert.equal(input.getAttribute('placeholder'), 'C:/adb.exe', 'new placeholder path is not overwritten by the old original')
  input.setAttribute('placeholder', 'Not detected'); flushObservers()
  assert.equal(input.getAttribute('placeholder'), 'Not detected')

  titled.setAttribute('title', 'Stop'); flushObservers()
  assert.equal(titled.getAttribute('title'), 'Durdur', 'new title is translated, not restored to Play')
  titled.setAttribute('title', 'Play'); flushObservers()
  assert.equal(titled.getAttribute('title'), 'Oynat')

  text.childNodes[0].textContent = 'Stop'; flushObservers()
  assert.equal(text.childNodes[0].textContent, 'Durdur', 'changed text data is translated, not restored')
  text.childNodes[0].textContent = 'Play'; flushObservers()
  assert.equal(text.childNodes[0].textContent, 'Oynat')
})

test('attributes of .gb-mono inputs translate; only their text is skipped', () => {
  const { GB, root } = setup()
  const input = el('input', undefined, { placeholder: 'Play', title: 'Help' }, 'gb-mono')
  input.value = 'Play'
  const monoText = el('span', 'Play', { title: 'Play' }, 'gb-mono')
  root.appendChild(input); root.appendChild(monoText)
  GB.i18n.init(root); GB.i18n.setLanguage('tr'); flushObservers()
  assert.equal(input.getAttribute('placeholder'), 'Oynat')
  assert.equal(input.getAttribute('title'), 'Yardım')
  assert.equal(input.value, 'Play', 'mono input value untouched')
  assert.equal(monoText.getAttribute('title'), 'Oynat', 'mono element attribute translates')
  assert.equal(monoText.childNodes[0].textContent, 'Play', 'mono text content stays')
})

test('a field keeps its English aria-label: forms read the typed value by it', () => {
  const { GB, root } = setup()
  const input = el('input', undefined, { 'aria-label': 'Help' })
  root.appendChild(input)
  GB.i18n.init(root); GB.i18n.setLanguage('tr'); flushObservers()
  assert.equal(input.getAttribute('aria-label'), 'Help')
})

test('language names stay English and Türkçe in both languages', () => {
  const { GB, root } = setup()
  const en = el('option', 'English', { 'data-no-i18n': '' })
  const trOpt = el('option', 'Türkçe', { 'data-no-i18n': '' })
  root.appendChild(en); root.appendChild(trOpt)
  GB.i18n.init(root); GB.i18n.setLanguage('tr'); flushObservers()
  assert.equal(en.childNodes[0].textContent, 'English')
  assert.equal(trOpt.childNodes[0].textContent, 'Türkçe')
  assert.equal(GB.i18n.lookup('English'), 'English')
  assert.equal(GB.i18n.lookup('Türkçe'), 'Türkçe')
  const settings = readFileSync(join(PANEL, 'gb-settings.js'), 'utf8')
  assert.ok(settings.includes('data-lang="en" data-no-i18n'))
  assert.ok(settings.includes('data-lang="tr" data-no-i18n'))
})

test('"no project" translates once data-no-i18n is removed by the shell', () => {
  const { GB, root } = setup()
  const name = el('span', 'no project', { 'data-no-i18n': '' })
  root.appendChild(name)
  GB.i18n.init(root); GB.i18n.setLanguage('tr'); flushObservers()
  assert.equal(name.childNodes[0].textContent, 'no project', 'skipped while a real name marker is on')
  name.removeAttribute('data-no-i18n')
  GB.i18n.apply(root); flushObservers()
  assert.equal(name.childNodes[0].textContent, 'proje yok', 'translatable without the marker')
  const app = readFileSync(join(PANEL, 'gb-app.js'), 'utf8')
  assert.ok(app.includes("projectLabel !== 'no project'"), 'shell toggles the marker only for real names')
  assert.ok(app.includes("removeAttribute('data-no-i18n')"))
})

test('patterns translate, {1} translates the captured part again', () => {
  const { GB, root } = setup()
  GB.languages.tr.patterns.push([/^(\w+) mode$/, '{1} modu'])
  const miss = el('span', '3 missing')
  const mode = el('span', 'Play mode')
  const dev = el('span', '2 device(s)')
  root.appendChild(miss); root.appendChild(mode); root.appendChild(dev)
  GB.i18n.init(root); GB.i18n.setLanguage('tr'); flushObservers()
  assert.equal(miss.childNodes[0].textContent, '3 eksik')
  assert.equal(mode.childNodes[0].textContent, 'Oynat modu')
  assert.equal(dev.childNodes[0].textContent, '2 cihaz')
  assert.equal(GB.i18n.lookup('3 missing'), '3 eksik')
})

test('missing() lists untranslated drawn texts only while tr is on', () => {
  const { GB, root } = setup()
  root.appendChild(el('span', 'Something unusual'))
  root.appendChild(el('span', 'Play'))
  GB.i18n.init(root)
  assert.deepEqual([...GB.i18n.missing()], [])
  GB.i18n.setLanguage('tr'); flushObservers()
  assert.deepEqual([...GB.i18n.missing()], ['Something unusual'])
  GB.i18n.setLanguage('en')
  assert.deepEqual([...GB.i18n.missing()], [])
})

test('observer translates late nodes and settles without a loop', () => {
  const { GB, root } = setup()
  GB.i18n.init(root); GB.i18n.setLanguage('tr'); flushObservers()
  const late = el('button', 'Play')
  root.appendChild(late)
  flushObservers()
  assert.equal(late.childNodes[0].textContent, 'Oynat')
  const afterFirst = GB.i18n.stats().writes
  flushObservers(); flushObservers()
  assert.equal(GB.i18n.stats().writes, afterFirst, 're-observing translated nodes writes nothing')
  GB.i18n.apply(root); flushObservers()
  assert.equal(GB.i18n.stats().writes, afterFirst, 'apply is idempotent')
})

test('GB.setText does not rewrite a translated node, and a new value is translated', () => {
  const { GB, root } = setup()
  const span = el('span', 'Play')
  root.appendChild(span)
  GB.i18n.init(root); GB.i18n.setLanguage('tr'); flushObservers()
  assert.equal(span.childNodes[0].textContent, 'Oynat')
  const before = GB.i18n.stats().writes
  GB.setText(span, 'Play')
  assert.equal(span.childNodes[0].textContent, 'Oynat', 'same original keeps translation')
  assert.equal(GB.i18n.stats().writes, before)
  GB.setText(span, 'Stop')
  assert.equal(span.childNodes[0].textContent, 'Durdur', 'new original is translated at once')
  GB.i18n.setLanguage('en'); flushObservers()
  assert.equal(span.childNodes[0].textContent, 'Stop', 'restore returns the latest original')
})

test('stored tr wins on init and setLanguage persists', async () => {
  const { GB, root, stored } = setup()
  stored['language'] = 'tr'
  GB.i18n.init(root)
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r))
  assert.equal(GB.i18n.language(), 'tr', 'stored language wins over navigator default')
  GB.i18n.setLanguage('en')
  await new Promise((r) => setImmediate(r))
  assert.equal(stored['language'], 'en')
})

test('index.html loads language scripts and marks name slots', () => {
  const html = readFileSync(join(PANEL, 'index.html'), 'utf8')
  assert.ok(html.indexOf('gb-lang-tr.js') < html.indexOf('gb-i18n.js'))
  assert.ok(html.indexOf('gb-i18n.js') < html.indexOf('gb-app.js'))
  assert.ok(html.includes('data-role="project-name" data-no-i18n'))
  assert.ok(html.includes('data-role="target" data-no-i18n'))
  for (const f of ['gb-app.js', 'gb-home.js', 'gb-settings.js', 'gb-target.js', 'gb-device-row.js', 'gb-hosts.js']) {
    const src = readFileSync(join(PANEL, f), 'utf8')
    if (f === 'gb-settings.js') assert.ok(src.includes('data-role="language-buttons"'), f)
    else assert.ok(src.includes('data-no-i18n'), f)
  }
})

test('real Turkish dict: Skipped texts and process-list blocker', () => {
  const sandbox: Record<string, any> = {}
  sandbox.window = sandbox; sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(readFileSync(join(PANEL, 'gb-lang-tr.js'), 'utf8'), sandbox)
  const tr = sandbox.GB.languages.tr
  const translate = (text: string): string => {
    if (text in tr.exact) return tr.exact[text]
    for (const [re, repl] of tr.patterns) {
      const m = text.match(re)
      if (!m) continue
      let out = String(repl).replace(/\{(\d+)\}/g, (_a: string, n: string) => translate(m[Number(n)] ?? ''))
      out = out.replace(/\$(\d+)/g, (_a: string, n: string) => m[Number(n)] ?? '')
      return out
    }
    return text
  }
  assert.equal(
    translate('Restored 1 file(s), removed 0 file(s). Safety snapshot: s1. Skipped 1 file(s): missing.cfg.'),
    '1 dosya geri yüklendi, 0 dosya kaldırıldı. Güvenlik yedeği: s1. 1 dosya atlandı: missing.cfg.')
  assert.equal(translate('Skipped 2 file(s): a.cfg, b.cfg.'), '2 dosya atlandı: a.cfg, b.cfg.')
  assert.equal(translate('No files removed. Skipped 1 file(s): x.cfg.'), 'Dosya kaldırılmadı. 1 dosya atlandı: x.cfg.')
  assert.equal(
    translate('Fresh Run was not started: a possible Godot process for this project (process list unavailable) is still running; close it first. No files were changed.'),
    'Temiz başlangıç başlatılmadı: bu proje için olası bir Godot işlemi (işlem listesi alınamadı) hâlâ çalışıyor; önce kapat. Hiçbir dosya değiştirilmedi.')
})

test('the version in the status bar is the manifest version', () => {
  const { version } = JSON.parse(readFileSync(join(PANEL, '..', 'orca-plugin.json'), 'utf8'))
  assert.ok(readFileSync(join(PANEL, 'index.html'), 'utf8').includes(`>v${version}<`))
})
