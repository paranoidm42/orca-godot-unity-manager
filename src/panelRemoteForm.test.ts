import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as vm from 'node:vm'

class El {
  listeners = new Map<string, Function[]>(); _html = ''; _gbRemoteBound = false
  addEventListener(t: string, f: Function) { const a = this.listeners.get(t) ?? []; a.push(f); this.listeners.set(t, a) }
  querySelector() { return null }
  querySelectorAll() { return [] }
  contains() { return true }
  fire(type: string, e: any) { (this.listeners.get(type) ?? []).forEach((f) => f(e)) }
}
const btn = (attrs: Record<string, string>) => ({ getAttribute: (k: string) => attrs[k] ?? null })
const click = (el: El, action: string, extra: Record<string, string> = {}) =>
  el.fire('click', { target: { closest: () => btn({ 'data-action': action, ...extra }) } })
const input = (el: El, label: string, value: string) =>
  el.fire('input', { target: { getAttribute: (k: string) => (k === 'aria-label' ? label : null), value } })
async function flush(n = 20) { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)) }

function build(opts: { pickPath?: string; poll?: () => any } = {}) {
  const el = new El()
  const timers: Array<{ cb: Function; delay: any; fired: boolean; cleared: boolean }> = []
  const selected: string[] = []
  let pollState: any = { ready: false, paused: false, error: '', status: 'syncing' }
  const sandbox: any = {
    console, setTimeout: (cb: Function, delay?: any) => { const t = { cb, delay, fired: false, cleared: false }; timers.push(t); return t },
    clearTimeout: (t: any) => { if (t) t.cleared = true },
  }
  sandbox.window = sandbox; sandbox.globalThis = sandbox
  const GB: any = {
    esc: (s: any) => String(s ?? ''), icon: () => '', engineLabel: () => '', errorText: (e: any) => String(e?.message ?? e),
    setHtml: (node: El, h: string) => { node._html = h },
    actions: { selectProject: async (p: string) => { selected.push(p) } },
    rpc: async (name: string) => {
      switch (name) {
        case 'mirror.draft': return { draft: {} }
        case 'hosts.list': return { hosts: ['srv'], names: {} }
        case 'server.connect': return { ok: true, target: 'srv', home: '~', os: 'linux', message: '' }
        case 'server.browse': return { ok: true, path: '~', parent: '', entries: [], isProject: false }
        case 'game.pickFolder': return { ok: true, path: opts.pickPath ?? 'C:\\Games' }
        case 'mirror.add': return { ok: true, localPath: 'C:\\Games\\my-game', message: 'Mirrored' }
        case 'mirror.list':
          if (opts.poll) return opts.poll()
          return { installed: true, defaultRoot: '', mirrors: [{ localPath: 'C:\\Games\\my-game', ...pollState }] }
        default: return {}
      }
    },
  }
  sandbox.GB = GB
  vm.createContext(sandbox)
  vm.runInContext(readFileSync(join(process.cwd(), 'panel/gb-remote-form.js'), 'utf8'), sandbox, { filename: 'gb-remote-form.js' })
  return { el, GB, timers, selected, setPoll: (s: any) => { pollState = s } }
}
async function connected(b: ReturnType<typeof build>) {
  b.GB.remoteForm.mount(b.el); await flush()
  click(b.el, 'open-saved', { 'data-target': 'srv' }); await flush()
  assert.ok(b.el._html.includes('Server folder'), 'connected form: ' + b.el._html)
}
function fireDelay(b: ReturnType<typeof build>, delay: number) {
  const t = b.timers.find((x) => !x.fired && !x.cleared && x.delay === delay); assert.ok(t, 'timer ' + delay); t!.fired = true; t!.cb()
}

test('pick-local treats pick as parent, derives from folder, no doubling, typed stays', async () => {
  const b = build({ pickPath: 'C:\\Games' }); await connected(b)
  input(b.el, 'Server folder', '~/projects/my-game'); await flush(2)
  click(b.el, 'pick-local'); await flush()
  assert.ok(b.el._html.includes('value="C:\\Games\\my-game"'), 'derived: ' + b.el._html)
  input(b.el, 'Server folder', '~/projects/other-game'); await flush(2)
  click(b.el, 'browse-toggle'); await flush(2) // re-render
  assert.ok(b.el._html.includes('value="C:\\Games\\other-game"'), 'recomputed on folder change: ' + b.el._html)
  input(b.el, 'Local folder', 'D:\\typed\\here'); await flush(2)
  input(b.el, 'Server folder', '~/projects/third'); await flush(2)
  click(b.el, 'browse-toggle'); await flush(2)
  assert.ok(b.el._html.includes('value="D:\\typed\\here"'), 'typed local stays: ' + b.el._html)
})

test('pick-local does not double when parent already has folder name', async () => {
  const b = build({ pickPath: 'C:\\Games\\my-game' }); await connected(b)
  input(b.el, 'Server folder', '~/projects/my-game'); await flush(2)
  click(b.el, 'pick-local'); await flush()
  assert.ok(b.el._html.includes('value="C:\\Games\\my-game"') && !b.el._html.includes('my-game\\my-game'), 'no doubling')
})

test('add polls mirror.list every 2s, shows copying, selects only when ready', async () => {
  const b = build(); await connected(b)
  input(b.el, 'Server folder', '~/projects/my-game'); await flush(2)
  click(b.el, 'pick-local'); await flush()
  click(b.el, 'add'); await flush()
  assert.ok(b.el._html.includes('Copying files. The project opens when done.'), 'copying shown: ' + b.el._html)
  assert.deepEqual(b.selected, [], 'not selected before ready')
  fireDelay(b, 2000); await flush()
  assert.deepEqual(b.selected, [], 'still syncing')
  b.setPoll({ ready: true, paused: false, error: '', status: 'watching' })
  fireDelay(b, 2000); await flush()
  assert.deepEqual(b.selected, ['C:\\Games\\my-game'], 'selected when ready')
})

test('add stops polling on paused without selecting', async () => {
  const b = build(); await connected(b)
  input(b.el, 'Server folder', '~/projects/my-game'); await flush(2)
  click(b.el, 'add'); await flush()
  b.setPoll({ ready: false, paused: true, error: '', status: 'paused' })
  fireDelay(b, 2000); await flush()
  assert.deepEqual(b.selected, [])
  assert.ok(!b.timers.some((t) => !t.fired && !t.cleared && t.delay === 2000), 'polling stopped')
})
