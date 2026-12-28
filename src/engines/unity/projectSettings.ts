import { join } from 'node:path'

export interface PlayerInfo {
  textSerialized: boolean; productName: string; companyName: string; bundleVersion: string; versionCode: string
  androidPackage: string; customKeystore: boolean; keystoreName: string; keyaliasName: string
  webCompression: 'brotli'|'gzip'|'none'; webThreads: boolean; webFallback: boolean; il2cpp: boolean; splitApks: boolean
}
const defaultPlayer = (textSerialized: boolean): PlayerInfo => ({
  textSerialized,
  productName: '',
  companyName: '',
  bundleVersion: '',
  versionCode: '',
  androidPackage: '',
  customKeystore: false,
  keystoreName: '',
  keyaliasName: '',
  webCompression: 'brotli',
  webThreads: false,
  webFallback: false,
  il2cpp: false,
  splitApks: false
})

export function parsePlayerSettings(text: string | null): PlayerInfo | null {
  if (text === null) return null
  const raw = text.replace(/^\uFEFF/, '')
  if (!raw.startsWith('%YAML')) return defaultPlayer(false)

  const player = defaultPlayer(true)
  const lines = raw.split(/\r?\n/)
  const seen = new Set<string>()

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const top = /^  (\w+):[ ]?(.*)$/.exec(line)
    if (top === null) continue

    const key = top[1]
    if (seen.has(key)) continue
    seen.add(key)

    const value = top[2].trim()

    if (value === '' && (key === 'applicationIdentifier' || key === 'scriptingBackend')) {
      for (let j = i + 1; j < lines.length; j++) {
        const nestedLine = lines[j]
        const indent = nestedLine.match(/^ */)?.[0].length ?? 0
        if (nestedLine.trim() !== '' && indent <= 2) break

        const nested = /^    (\w+): (.*)$/.exec(nestedLine)
        if (nested !== null && nested[1] === 'Android') {
          const nestedValue = nested[2].trim()
          if (key === 'applicationIdentifier') player.androidPackage = nestedValue
          else player.il2cpp = nestedValue === '1'
        }
      }
    }

    if (key === 'productName') player.productName = value
    else if (key === 'companyName') player.companyName = value
    else if (key === 'bundleVersion') player.bundleVersion = value
    else if (key === 'AndroidBundleVersionCode') player.versionCode = value
    else if (key === 'androidUseCustomKeystore') player.customKeystore = value === '1'
    else if (key === 'AndroidKeystoreName') player.keystoreName = value
    else if (key === 'AndroidKeyaliasName') player.keyaliasName = value
    else if (key === 'webGLCompressionFormat') player.webCompression = value === '1' ? 'gzip' : value === '2' ? 'none' : 'brotli'
    else if (key === 'webGLThreadsSupport') player.webThreads = value === '1'
    else if (key === 'webGLDecompressionFallback') player.webFallback = value === '1'
    else if (key === 'AndroidBuildApkPerCpuArchitecture') player.splitApks = value === '1'
  }

  return player
}

export function playerSettingsPath(root: string): string {
  return join(root, 'ProjectSettings', 'ProjectSettings.asset')
}
