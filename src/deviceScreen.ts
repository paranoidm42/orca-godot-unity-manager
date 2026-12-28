export function isSerial(s: unknown): s is string {
  return typeof s === 'string' && s.length <= 128 && /^(?!-)[A-Za-z0-9._:-]+$/.test(s);
}
