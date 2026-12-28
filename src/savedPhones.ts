import { isValidWirelessAddress } from './deviceWireless.ts'
import type { WirelessCmdResult, WirelessResult } from './deviceWireless.ts'

export interface SavedPhone { address: string; name: string; id?: string }
export type PhoneKind = 'usb' | 'wifi' | 'server' | 'emulator'
export type PhoneState = 'connected' | 'saved' | 'unpaired' | 'nearby' | 'unauthorized' | 'offline'
export interface SavedPhoneView {
  id: string; name: string; address: string; serial: string; pairing: string
  kind: PhoneKind; state: PhoneState; connected: boolean
}
export interface SavedPhonesDeps {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  adb(args: string[]): Promise<WirelessCmdResult>
  connect(address: string): Promise<WirelessResult>
  pair?(address: string, code: string): Promise<WirelessResult>
  delay?(ms: number): Promise<void>
}
export const SAVED_PHONES_KEY = 'savedPhones'

function escapeRegExp(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }
function hostOf(address: string): string { return address.slice(0, address.lastIndexOf(':')) }
function errText(e: unknown): string { return e instanceof Error ? e.message : String(e) }

/** Hardware id from an mDNS service name / serial: `adb-<id>-<suffix>[._adb-tls-connect._tcp]`. */
export function hardwareId(name: string): string | null {
  const m = /^adb-([^-]+)-/.exec(name)
  return m ? m[1] : null
}

export function parseMdnsConnectPort(text: string, host: string): number | null {
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes('_adb-tls-connect')) continue
    const match = new RegExp(`${escapeRegExp(host)}:(\\d{1,5})\\b`).exec(line)
    if (!match) continue
    const port = Number(match[1])
    if (Number.isInteger(port) && port >= 1 && port <= 65535) return port
  }
  return null
}

export interface MdnsService { name: string; type: string; address: string; hardwareId: string | null; tls: boolean; pairing: boolean }
export function parseMdnsServices(text: string): MdnsService[] {
  const out: MdnsService[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\S+)\s+(\S+)\s+(\S+:\d{1,5})\s*$/.exec(line.trim())
    if (!m) continue
    const port = Number(m[3].slice(m[3].lastIndexOf(':') + 1))
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue
    out.push({ name: m[1], type: m[2], address: m[3], hardwareId: hardwareId(m[1]), tls: m[2].includes('_adb-tls-connect'), pairing: m[2].includes('_adb-tls-pairing') })
  }
  return out
}

export function normalizeSavedPhones(raw: unknown): SavedPhone[] {
  if (!Array.isArray(raw)) return []
  const out: SavedPhone[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const { address, name, id } = item as { address?: unknown; name?: unknown; id?: unknown }
    if (!isValidWirelessAddress(address)) continue
    if (out.some((p) => p.address === address)) continue
    const entry: SavedPhone = { address, name: typeof name === 'string' && name.trim() ? name.trim() : hostOf(address) }
    if (typeof id === 'string' && id.trim()) entry.id = id.trim()
    out.push(entry)
  }
  return out
}

export interface AdbDevice { serial: string; state: string; model: string | null }
export function parseAdbDevices(text: string): AdbDevice[] {
  const out: AdbDevice[] = []
  for (const line of text.split(/\r?\n/).slice(1)) {
    const m = /^(\S+)\s+(\S+)(.*)$/.exec(line.trim())
    if (!m) continue
    const model = /\bmodel:(\S+)/.exec(m[3])
    out.push({ serial: m[1], state: m[2], model: model ? model[1].replace(/_/g, ' ') : null })
  }
  return out
}

/** One row per phone: adb auto-connects a paired phone as `adb-<id>-…` while we may also connect it by IP:port. */
export function dropDuplicateDevices<T extends { serial: string; state: string }>(devices: T[], mdnsText: string, keep?: string): T[] {
  const byAddress = new Map<string, string>()
  for (const s of parseMdnsServices(mdnsText)) if (s.hardwareId && !byAddress.has(s.address)) byAddress.set(s.address, s.hardwareId)
  const hwOf = (serial: string): string | null => hardwareId(serial) ?? byAddress.get(serial) ?? null
  const rank = (d: T): number => (d.state === 'device' ? 0 : 1) * 4 + (keep && d.serial === keep ? 0 : 1) * 2 + (d.serial.startsWith('adb-') ? 0 : 1)
  const groups = new Map<string, T>()
  const order: T[] = []
  const grouped: T[] = []
  for (const d of devices) {
    const hw = hwOf(d.serial)
    if (!hw) { grouped.push(d); continue }
    const prev = groups.get(hw)
    if (!prev) { groups.set(hw, d); grouped.push(d); order.push(d); continue }
    if (rank(d) < rank(prev)) { groups.set(hw, d); grouped[grouped.indexOf(prev)] = d }
  }
  return grouped
}

function classifySerial(serial: string): PhoneKind | null {
  if (serial.startsWith('emulator-')) return 'emulator'
  if (serial.startsWith('adb-')) return 'wifi'
  if (serial.includes(':')) return hostOf(serial) === '127.0.0.1' ? 'server' : 'wifi'
  return 'usb'
}
/** Identity used to merge sightings of the same phone. */
function mergeKey(hw: string | null, address: string, serial: string, kind: PhoneKind): string {
  if (hw) return `hw:${hw}`
  if (kind === 'server') return `addr:${address || serial}`
  if (kind === 'wifi') return `ip:${hostOf(address || serial)}`
  return `serial:${serial}`
}

export function createSavedPhones(deps: SavedPhonesDeps) {
  async function readAll(): Promise<SavedPhone[]> {
    try { return normalizeSavedPhones(await deps.get(SAVED_PHONES_KEY)) } catch { return [] }
  }
  async function writeAll(phones: SavedPhone[]): Promise<void> {
    await deps.set(SAVED_PHONES_KEY, phones)
  }
  async function modelFor(serial: string): Promise<string> {
    try {
      const r = await deps.adb(['-s', serial, 'shell', 'getprop', 'ro.product.model'])
      const model = `${r.stdout}\n${r.stderr}`.split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? ''
      if (r.code === 0 && model && !/error|closed/i.test(model)) return model
    } catch {}
    return serial.includes(':') ? hostOf(serial) : serial
  }
  async function adbText(args: string[]): Promise<string> {
    try { const r = await deps.adb(args); return `${r.stdout}\n${r.stderr}` } catch { return '' }
  }

  async function save(address: string, serial?: string, known?: { name?: string; id?: string | null }): Promise<SavedPhone | null> {
    if (!isValidWirelessAddress(address)) return null
    const name = known?.name && known.name !== hostOf(address) ? known.name : await modelFor(serial ?? address)
    const entry: SavedPhone = { address, name: name || hostOf(address) }
    const hw = known?.id ?? hardwareId(serial ?? '') ?? hardwareId(address)
    if (hw) entry.id = hw
    const phones = await readAll()
    const idx = phones.findIndex((p) => (hw && p.id === hw) || p.address === address || (entry.id && hostOf(p.address) === hostOf(address) && hostOf(address) !== '127.0.0.1'))
    if (idx >= 0) phones[idx] = entry; else phones.push(entry)
    await writeAll(phones).catch(() => {})
    return entry
  }
  async function saveOnSuccess(result: WirelessResult): Promise<WirelessResult> {
    if (result.ok && result.serial && classifySerial(result.serial) === 'wifi') await save(result.serial).catch(() => null)
    return result
  }
  /** A successful pair is saved at the connect port discovered over mDNS for the same host (pairing port != connect port). */
  async function savePair(address: string, result: WirelessResult): Promise<WirelessResult> {
    if (!result.ok || !isValidWirelessAddress(address)) return result
    let target = address
    let hw: string | null = null
    try {
      const text = await adbText(['mdns', 'services'])
      const port = parseMdnsConnectPort(text, hostOf(address))
      if (port) target = `${hostOf(address)}:${port}`
      hw = parseMdnsServices(text).find((s) => s.address === target)?.hardwareId ?? null
    } catch {}
    await save(target, undefined, { id: hw }).catch(() => null)
    return { ...result, serial: target }
  }

  async function list(): Promise<{ phones: SavedPhoneView[] }> {
    const [saved, devicesText, mdnsText] = await Promise.all([
      readAll(),
      adbText(['devices', '-l']),
      adbText(['mdns', 'services']),
    ])
    const devices = parseAdbDevices(devicesText)
    const services = parseMdnsServices(mdnsText)
    // Prefer the TLS-connect address over the plain _adb._tcp one for the same hardware id.
    const mdnsByHw = new Map<string, MdnsService>()
    const mdnsByIp = new Map<string, MdnsService>()
    const pairingByHw = new Map<string, MdnsService>()
    for (const s of services) {
      if (s.pairing) { if (s.hardwareId) pairingByHw.set(s.hardwareId, s); continue }
      const key = s.hardwareId ? `hw:${s.hardwareId}` : `ip:${hostOf(s.address)}`
      const prev = mdnsByHw.get(key)
      if (!prev || (s.tls && !prev.tls)) mdnsByHw.set(key, s)
      mdnsByIp.set(hostOf(s.address), s.tls ? s : mdnsByIp.get(hostOf(s.address)) ?? s)
    }

    interface Entry { view: SavedPhoneView; key: string }
    const entries: Entry[] = []
    const byKey = new Map<string, Entry>()
    const upsert = (key: string, view: SavedPhoneView, nameHint?: string) => {
      const existing = byKey.get(key)
      if (existing) {
        // Connected sighting wins for serial/address/kind/state; keep a real name over a derived one.
        const derived = (v: SavedPhoneView) => hostOf(v.serial) === v.name || v.name === v.serial || v.name === v.id
        if (nameHint && (derived(existing.view) || view.state === 'connected')) existing.view.name = nameHint
        if (view.state === 'connected') { existing.view = { ...view, name: existing.view.name } }
        return existing
      }
      const entry: Entry = { key, view }
      entries.push(entry); byKey.set(key, entry)
      return entry
    }

    const toSave: SavedPhone[] = []
    // 1) Connected devices (USB, Wi-Fi, server tunnels).
    for (const d of devices) {
      const state: PhoneState | null = d.state === 'device' ? 'connected' : d.state === 'unauthorized' ? 'unauthorized' : d.state === 'offline' ? 'offline' : null
      if (!state) continue
      const kind = classifySerial(d.serial)
      if (!kind) continue
      const hw = hardwareId(d.serial)
      const mdns = hw ? mdnsByHw.get(`hw:${hw}`) : undefined
      const address = kind === 'usb' || kind === 'emulator' ? d.serial : mdns?.address ?? (d.serial.includes(':') ? d.serial : '')
      const key = mergeKey(hw, address || d.serial, d.serial, kind)
      const ip = address.includes(':') ? hostOf(address) : null
      const savedHit = saved.find((p) => (hw && p.id === hw) || p.address === address || (ip && hostOf(p.address) === ip && kind === 'wifi'))
      const name = d.model ?? savedHit?.name ?? (ip ?? hw ?? d.serial)
      const id = hw ?? (kind === 'server' ? (address || d.serial) : ip ?? d.serial)
      upsert(key, { id, name, address, serial: d.serial, pairing: hw ? pairingByHw.get(hw)?.address ?? '' : '', kind, state, connected: state === 'connected' }, name)
      // Auto-save connected Wi-Fi phones at their current connect address.
      if (state === 'connected' && kind === 'wifi' && isValidWirelessAddress(address)) {
        const entry: SavedPhone = { address, name }
        if (hw) entry.id = hw
        toSave.push(entry)
      }
    }
    // 2) Saved phones not currently connected.
    for (const p of saved) {
      const kind: PhoneKind = hostOf(p.address) === '127.0.0.1' ? 'server' : 'wifi'
      const hw = p.id ?? null
      const key = mergeKey(hw, p.address, p.address, kind)
      if (byKey.has(key)) continue
      const id = hw ?? (kind === 'server' ? p.address : hostOf(p.address))
      upsert(key, { id, name: p.name, address: p.address, serial: p.address, pairing: hw ? pairingByHw.get(hw)?.address ?? '' : '', kind, state: 'saved', connected: false })
    }
    // 3) Pairing services alone are not rows; they only fill `pairing` on their phone's row (step 4).
    // 4) mDNS services not already known: TLS-connect seen but never paired/saved here is `unpaired`; plain _adb._tcp is `nearby`.
    for (const s of services) {
      if (s.pairing) continue
      const key = s.hardwareId ? `hw:${s.hardwareId}` : `ip:${hostOf(s.address)}`
      const chosen = mdnsByHw.get(key)
      if (chosen && chosen !== s) continue // plain _adb._tcp shadowed by its tls-connect twin
      if (byKey.has(key)) continue
      if (saved.some((p) => (s.hardwareId && p.id === s.hardwareId) || hostOf(p.address) === hostOf(s.address))) continue
      const id = s.hardwareId ?? hostOf(s.address)
      const state: PhoneState = s.tls ? 'unpaired' : 'nearby'
      upsert(key, { id, name: id, address: s.address, serial: s.name, pairing: s.hardwareId ? pairingByHw.get(s.hardwareId)?.address ?? '' : '', kind: 'wifi', state, connected: false })
    }
    // Phones known from devices/saved may also be mid-pairing: surface the fresh pairing address on their row.
    for (const e of entries) {
      if (!e.view.pairing && e.view.kind === 'wifi') {
        const addr = pairingByHw.get(e.view.id)?.address ?? pairingByHw.get(hardwareId(e.view.serial) ?? '')?.address
        if (addr) e.view.pairing = addr
        if (addr && e.view.state === 'nearby') e.view.state = 'unpaired'
      }
    }

    if (toSave.length) {
      const merged = [...saved]
      for (const e of toSave) {
        const idx = merged.findIndex((p) => (e.id && p.id === e.id) || p.address === e.address || hostOf(p.address) === hostOf(e.address))
        if (idx >= 0) merged[idx] = e; else merged.push(e)
      }
      await writeAll(merged).catch(() => {})
    }
    return { phones: entries.map((e) => e.view) }
  }

  async function connectSaved(address: string): Promise<WirelessResult> {
    if (!isValidWirelessAddress(address)) return { ok: false, message: 'Invalid address. Use host:port (port 1-65535).' }
    const first = await deps.connect(address).catch((e: unknown) => ({ ok: false, message: errText(e) } as WirelessResult))
    if (first.ok) { await save(first.serial ?? address).catch(() => null); return first }
    let newAddress: string | null = null
    try {
      const text = await adbText(['mdns', 'services'])
      const savedEntry = (await readAll()).find((p) => p.address === address)
      // Hardware id first: the phone's IP can change, its mDNS name does not.
      const byHw = savedEntry?.id ? parseMdnsServices(text).find((s) => s.hardwareId === savedEntry.id && s.tls) : undefined
      if (byHw) newAddress = byHw.address
      else {
        const port = parseMdnsConnectPort(text, hostOf(address))
        if (port && port !== Number(address.slice(address.lastIndexOf(':') + 1))) newAddress = `${hostOf(address)}:${port}`
      }
    } catch {}
    if (!newAddress) return first
    const second = await deps.connect(newAddress).catch((e: unknown) => ({ ok: false, message: errText(e) } as WirelessResult))
    if (!second.ok) return second
    const phones = await readAll()
    const idx = phones.findIndex((p) => p.address === address)
    const name = idx >= 0 ? phones[idx].name : await modelFor(newAddress)
    const entry: SavedPhone = { address: newAddress, name }
    if (idx >= 0) { if (phones[idx].id) entry.id = phones[idx].id; phones[idx] = entry } else phones.push(entry)
    await writeAll(phones).catch(() => {})
    return { ...second, serial: newAddress }
  }

  async function mdnsServices(): Promise<MdnsService[]> {
    return parseMdnsServices(await adbText(['mdns', 'services']))
  }
  const defaultDelay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
  async function waitForConnectAddress(id: string, timeoutMs = 10000, stepMs = 500): Promise<string | null> {
    const delay = deps.delay ?? defaultDelay
    for (let waited = 0; ; waited += stepMs) {
      const svc = (await mdnsServices()).find((s) => s.tls && s.hardwareId === id)
      if (svc) return svc.address
      if (waited >= timeoutMs) return null
      await delay(stepMs)
    }
  }
  /** Serial adb already has online for this hardware id (or address/host), or null. */
  async function onlineSerialFor(target: { id?: string; address?: string; host?: string }): Promise<string | null> {
    const [devicesText, mdnsText] = await Promise.all([adbText(['devices', '-l']), adbText(['mdns', 'services'])])
    const services = parseMdnsServices(mdnsText)
    const hwForAddress = (addr: string) => services.find((s) => s.address === addr)?.hardwareId ?? null
    let hw = target.id && !target.id.includes(':') ? target.id : null
    if (!hw && target.address) hw = hardwareId(target.address) ?? hwForAddress(target.address)
    if (!hw && target.host) hw = services.find((s) => s.tls && hostOf(s.address) === target.host)?.hardwareId ?? null
    const online = dropDuplicateDevices(parseAdbDevices(devicesText), mdnsText).filter((d) => d.state === 'device')
    const hit = online.find((d) => d.serial === target.address || d.serial === target.id || (hw !== null && (hardwareId(d.serial) === hw || hwForAddress(d.serial) === hw)) || (!!target.host && d.serial.includes(':') && hostOf(d.serial) === target.host))
    return hit?.serial ?? null
  }
  /** Pair by hardware id: fresh pairing address from mDNS, pair, wait up to 10 s for the connect port, connect, save. */
  async function pairById(id: string, code: string): Promise<WirelessResult> {
    if (!id?.trim()) return { ok: false, message: 'Missing phone id.' }
    if (!deps.pair) return { ok: false, message: 'Pairing is not available.' }
    const pairingSvc = (await mdnsServices()).find((s) => s.pairing && s.hardwareId === id)
    if (!pairingSvc) return { ok: false, message: 'No pairing service found for this phone. Open "Pair device with pairing code" on the phone and try again.' }
    const paired = await deps.pair(pairingSvc.address, String(code ?? '').replace(/\s+/g, '')).catch((e: unknown) => ({ ok: false, message: errText(e) } as WirelessResult))
    if (!paired.ok) return paired
    const already = await onlineSerialFor({ id })
    if (already) return { ok: true, message: 'Paired and connected.', serial: already }
    const connectAddress = await waitForConnectAddress(id)
    if (!connectAddress) return { ok: false, message: 'Paired, but no connect service appeared within 10 seconds. Try Connect.' }
    const connected = await deps.connect(connectAddress).catch((e: unknown) => ({ ok: false, message: errText(e) } as WirelessResult))
    if (!connected.ok) return connected
    const existing = (await readAll()).find((p) => p.id === id)
    await save(connectAddress, undefined, { id, name: existing?.name }).catch(() => null)
    return { ok: true, message: 'Paired and connected.', serial: connectAddress }
  }
  async function waitForConnectAddressByHost(host: string, timeoutMs = 10000, stepMs = 500): Promise<string | null> {
    const delay = deps.delay ?? defaultDelay
    for (let waited = 0; ; waited += stepMs) {
      const svc = (await mdnsServices()).find((s) => s.tls && hostOf(s.address) === host)
      if (svc) return svc.address
      if (waited >= timeoutMs) return null
      await delay(stepMs)
    }
  }
  /** Pair at the pairing port, then find the (different) connect port by itself within 10 s and connect. */
  async function pairAndConnect(address: string, code: string): Promise<WirelessResult> {
    if (!deps.pair) return { ok: false, message: 'Pairing is not available.' }
    if (!isValidWirelessAddress(address)) return { ok: false, message: 'Invalid address. Use host:port (port 1-65535).' }
    const normalized = String(code ?? '').replace(/\s+/g, '')
    const paired = await deps.pair(address, normalized).catch((e: unknown) => ({ ok: false, message: errText(e) } as WirelessResult))
    if (!paired.ok) return paired
    const already = await onlineSerialFor({ address, host: hostOf(address) })
    if (already) return { ok: true, message: 'Paired and connected.', serial: already }
    const connectAddress = await waitForConnectAddressByHost(hostOf(address))
    if (!connectAddress) return { ok: false, message: 'Paired, but no connect service appeared within 10 seconds. Enter the connect address below.' }
    const connected = await deps.connect(connectAddress).catch((e: unknown) => ({ ok: false, message: errText(e) } as WirelessResult))
    if (!connected.ok) return { ...connected, message: `${connected.message} Enter the connect address below if needed.` }
    await save(connectAddress).catch(() => null)
    return { ok: true, message: 'Paired and connected.', serial: connectAddress }
  }
  /** Connect by id: always resolve the address fresh from mDNS by hardware id (falling back to the saved entry). */
  async function connectById(id: string): Promise<WirelessResult> {
    if (!id?.trim()) return { ok: false, message: 'Missing phone id.' }
    const already = await onlineSerialFor({ id, address: isValidWirelessAddress(id) ? id : undefined, host: id.includes(':') ? hostOf(id) : undefined })
    if (already) return { ok: true, message: 'Already connected.', serial: already }
    const seen = (await mdnsServices()).filter((s) => !s.pairing && (s.hardwareId ?? hostOf(s.address)) === id)
    const svc = seen.find((s) => s.tls) ?? seen[0] // older phones only announce the plain _adb._tcp port
    let address = svc?.address ?? ''
    if (!address) {
      const savedEntry = (await readAll()).find((p) => p.id === id || p.address === id || hostOf(p.address) === id)
      address = savedEntry?.address ?? (isValidWirelessAddress(id) ? id : '')
    }
    if (!address) return { ok: false, message: 'Phone not found in mDNS services. Open Wireless debugging on the phone and try again.' }
    const result = await deps.connect(address).catch((e: unknown) => ({ ok: false, message: errText(e) } as WirelessResult))
    if (!result.ok) return result
    const existing = (await readAll()).find((p) => p.id === id || p.address === address)
    await save(address, undefined, { id: svc?.hardwareId ?? hardwareId(id) ?? undefined, name: existing?.name }).catch(() => null)
    return { ...result, serial: address }
  }

  async function forget(address: string): Promise<{ ok: boolean; message: string }> {
    if (!isValidWirelessAddress(address)) return { ok: false, message: 'Invalid address. Use host:port (port 1-65535).' }
    const phones = (await readAll()).filter((p) => p.address !== address)
    await writeAll(phones).catch(() => {})
    try { await deps.adb(['disconnect', address]) } catch {}
    return { ok: true, message: `Forgotten ${address}.` }
  }

  return { save, saveOnSuccess, savePair, pairAndConnect, list, connect: connectSaved, connectById, pair: pairById, forget }
}
export type SavedPhonesService = ReturnType<typeof createSavedPhones>
