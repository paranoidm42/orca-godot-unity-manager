import type { FpsSample } from './protocol'

export const FPS_HISTORY_LIMIT = 60
export const FPS_SAMPLE_INTERVAL_MS = 5000

export function isGodotPerfLine(line: string): boolean {
  return /\bPERF\s+fps\s*=/i.test(line)
}

export function parseGodotPerfFps(line: string): number | null {
  const match = line.match(/\bPERF\s+fps\s*=\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)/i)
  if (!match) return null
  const fps = Number(match[1])
  return Number.isFinite(fps) && fps >= 0 ? fps : null
}

export function appendFpsSample(samples: readonly FpsSample[], sample: FpsSample): FpsSample[] {
  return [...samples, sample].slice(-FPS_HISTORY_LIMIT)
}

export function shouldSampleFps(at: number, lastSampleAt: number | null): boolean {
  return lastSampleAt === null || at - lastSampleAt >= FPS_SAMPLE_INTERVAL_MS
}
