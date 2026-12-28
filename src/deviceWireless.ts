import { isSerial } from './deviceScreen.ts'

export interface WirelessCmdResult { code: number; stdout: string; stderr: string }
export interface WirelessDeps {
  adb(args: string[], signal?: AbortSignal): Promise<WirelessCmdResult>
  delay(ms: number): Promise<void>
}
export interface WirelessResult { ok: boolean; message: string; serial?: string }

const ADDRESS_RE = /^(?!-)[A-Za-z0-9._-]+:(\d{1,5})$/
const PAIR_CODE_RE = /^\d{6}$/
const CONNECT_FAILURE_RE = /cannot connect|failed to connect|unable to connect|error:/i
const CONNECT_OK_RE = /(?:already )?connected to /i
const PAIR_FAILURE_RE = /failed|error:/i

export function isValidWirelessAddress(address: unknown): address is string {
  if (typeof address !== 'string' || address.startsWith('-') || /\s/.test(address)) return false
  const match = ADDRESS_RE.exec(address)
  if (!match) return false
  const port = Number(match[1])
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function resultText(result: WirelessCmdResult): string {
  return (result.stdout.trim() || result.stderr.trim() || 'adb failed').slice(0, 300)
}

function parseWlan0Ipv4(text: string): string | null {
  const match = /\binet\s+(\d{1,3}(?:\.\d{1,3}){3})(?:\/\d{1,2})?/.exec(text)
  if (!match) return null
  const octets = match[1].split('.').map(Number)
  if (octets.some((n) => n < 0 || n > 255)) return null
  return match[1]
}

export function createDeviceWireless(deps: WirelessDeps): {
  connect(address: string): Promise<WirelessResult>
  pair(address: string, code: string): Promise<WirelessResult>
  goWireless(serial: string): Promise<WirelessResult>
} {
  async function connectAddress(address: string): Promise<WirelessResult> {
    let result: WirelessCmdResult
    try {
      result = await deps.adb(['connect', address])
    } catch (error) {
      return { ok: false, message: errorMessage(error) }
    }
    const text = resultText(result)
    const combined = `${result.stdout} ${result.stderr}`.trim()
    // adb connect exits 0 on failure, so its text decides the outcome.
    if (result.code !== 0 || CONNECT_FAILURE_RE.test(combined) || !CONNECT_OK_RE.test(combined)) {
      return { ok: false, message: text }
    }
    return { ok: true, message: text, serial: address }
  }

  async function connect(address: string): Promise<WirelessResult> {
    if (!isValidWirelessAddress(address)) {
      return { ok: false, message: 'Invalid address. Use host:port (port 1-65535).' }
    }
    return connectAddress(address)
  }

  async function pair(address: string, code: string): Promise<WirelessResult> {
    if (!isValidWirelessAddress(address)) {
      return { ok: false, message: 'Invalid address. Use host:port (port 1-65535).' }
    }
    const normalizedCode = typeof code === 'string' ? code.replace(/\s+/g, '') : ''
    if (!PAIR_CODE_RE.test(normalizedCode)) {
      return { ok: false, message: 'Invalid pairing code. Use the 6-digit code shown on the phone.' }
    }
    let result: WirelessCmdResult
    try {
      result = await deps.adb(['pair', address, normalizedCode])
    } catch (error) {
      return { ok: false, message: errorMessage(error) }
    }
    const text = resultText(result)
    const combined = `${result.stdout} ${result.stderr}`.trim()
    if (result.code !== 0 || PAIR_FAILURE_RE.test(combined) || !/paired/i.test(combined)) {
      return { ok: false, message: text }
    }
    // The pairing port is not the connect port, so no serial is returned.
    return { ok: true, message: text }
  }

  async function goWireless(serial: string): Promise<WirelessResult> {
    if (!isSerial(serial)) {
      return { ok: false, message: 'Invalid serial.' }
    }

    let ipResult: WirelessCmdResult
    try {
      ipResult = await deps.adb(['-s', serial, 'shell', 'ip', '-4', 'addr', 'show', 'wlan0'])
    } catch (error) {
      return { ok: false, message: errorMessage(error) }
    }
    if (ipResult.code !== 0) return { ok: false, message: resultText(ipResult) }
    const ip = parseWlan0Ipv4(`${ipResult.stdout}\n${ipResult.stderr}`)
    if (!ip) return { ok: false, message: 'Could not read the wlan0 IPv4 address. Connect the phone to Wi-Fi and try again.' }

    let tcpipResult: WirelessCmdResult
    try {
      tcpipResult = await deps.adb(['-s', serial, 'tcpip', '5555'])
    } catch (error) {
      return { ok: false, message: errorMessage(error) }
    }
    if (tcpipResult.code !== 0) return { ok: false, message: resultText(tcpipResult) }

    const address = `${ip}:5555`
    let last: WirelessResult = { ok: false, message: 'Could not connect over Wi-Fi.' }
    for (let attempt = 1; attempt <= 5; attempt++) {
      last = await connectAddress(address)
      if (last.ok) return last
      if (attempt < 5) await deps.delay(1000)
    }
    return last
  }

  return { connect, pair, goWireless }
}
