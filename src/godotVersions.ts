import { godotVersionFromName, type GodotExecutableInfo } from './toolDetector.ts';

export const ADDED_GODOTS_KEY = 'addedGodots';

export interface GodotVersionItem {
  path: string;
  version: string;
  default: boolean;
  added: boolean;
}

export interface GodotVersionsResult {
  ok: boolean;
  message: string;
  items: GodotVersionItem[];
}

export interface GodotVersionsDeps {
  storage: {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<void>;
  };
  detected(): Promise<GodotExecutableInfo[]>;
  defaultPath(): Promise<string>;
  setDefault(path: string): Promise<void>;
  exists(path: string): boolean;
  isDirectory(path: string): boolean;
  scanFolder?(path: string): Promise<string[]>;
  versionOf?(path: string): string;
}

const base = (p: string) => p.split(/[\\/]/).pop() ?? p;
const dir = (p: string) => p.split(/[\\/]/).slice(0, -1).join('\\') || p;

export function versionOfPath(path: string): string {
  return godotVersionFromName(base(path)) || godotVersionFromName(base(dir(path)));
}

/** Case-insensitive on Windows-style paths (backslashes or drive letters). */
export function godotPathKey(path: string): string {
  const trimmed = path.trim();
  return /\\|^[A-Za-z]:/.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

export function normalizeAddedGodots(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) continue;
    const path = item.trim();
    const key = godotPathKey(path);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(path);
  }
  return out;
}

export function buildGodotVersionItems(opts: {
  detected: readonly GodotExecutableInfo[];
  added: readonly string[];
  defaultPath: string;
  exists?: (path: string) => boolean;
}): GodotVersionItem[] {
  const addedKeys = new Set(normalizeAddedGodots(opts.added).map(godotPathKey));
  const defaultKey = godotPathKey(opts.defaultPath.trim());
  const byKey = new Map<string, GodotVersionItem>();
  const put = (path: string, version: string) => {
    const key = godotPathKey(path);
    if (!byKey.has(key)) {
      byKey.set(key, { path, version: version || versionOfPath(path), default: key === defaultKey && defaultKey !== '', added: addedKeys.has(key) });
    }
  };
  for (const item of opts.detected) put(item.path, item.version);
  for (const path of normalizeAddedGodots(opts.added)) {
    if (opts.exists && !opts.exists(path)) continue;
    put(path, '');
  }
  // The configured default always appears, even if detection missed it.
  if (defaultKey && !byKey.has(defaultKey) && (!opts.exists || opts.exists(opts.defaultPath.trim()))) {
    put(opts.defaultPath.trim(), '');
  }
  return [...byKey.values()];
}

export function createGodotVersions(deps: GodotVersionsDeps) {
  const versionOf = deps.versionOf ?? versionOfPath;

  async function added(): Promise<string[]> {
    return normalizeAddedGodots(await deps.storage.get(ADDED_GODOTS_KEY).catch(() => null));
  }

  async function saveAdded(list: string[]): Promise<void> {
    await deps.storage.set(ADDED_GODOTS_KEY, normalizeAddedGodots(list));
  }

  async function list(): Promise<GodotVersionItem[]> {
    const [detected, addedList, defaultPath] = await Promise.all([deps.detected(), added(), deps.defaultPath()]);
    return buildGodotVersionItems({ detected, added: addedList, defaultPath, exists: deps.exists });
  }

  async function add(path: string): Promise<GodotVersionsResult> {
    const trimmed = path.trim();
    if (!trimmed || !deps.exists(trimmed)) {
      return { ok: false, message: `Godot path does not exist: ${trimmed || path}`, items: await list() };
    }
    let candidates: string[];
    if (deps.isDirectory(trimmed)) {
      candidates = deps.scanFolder ? await deps.scanFolder(trimmed) : [];
      candidates = candidates.filter((c) => deps.exists(c) && !deps.isDirectory(c));
    } else {
      candidates = [trimmed];
    }
    if (candidates.length === 0) {
      return { ok: false, message: `No Godot executable found in: ${trimmed}`, items: await list() };
    }
    const current = await added();
    const merged = normalizeAddedGodots([...current, ...candidates]);
    await saveAdded(merged);
    const fresh = candidates.filter((c) => !current.some((p) => godotPathKey(p) === godotPathKey(c)));
    return {
      ok: true,
      message: fresh.length ? `Added ${fresh.map(versionOf).filter(Boolean).join(', ') || `${fresh.length} Godot version(s)`}.` : 'That Godot version is already in the list.',
      items: await list(),
    };
  }

  async function remove(path: string): Promise<GodotVersionsResult> {
    const trimmed = path.trim();
    const key = godotPathKey(trimmed);
    const current = await added();
    const next = current.filter((p) => godotPathKey(p) !== key);
    if (next.length === current.length) {
      return { ok: false, message: `Only added Godot versions can be removed: ${trimmed}`, items: await list() };
    }
    await saveAdded(next);
    return { ok: true, message: `Removed ${versionOf(trimmed) || trimmed} from the list.`, items: await list() };
  }

  async function setDefault(path: string): Promise<GodotVersionsResult> {
    const trimmed = path.trim();
    if (!trimmed || !deps.exists(trimmed) || deps.isDirectory(trimmed)) {
      return { ok: false, message: `Godot executable does not exist: ${trimmed || path}`, items: await list() };
    }
    await deps.setDefault(trimmed);
    return { ok: true, message: `${versionOf(trimmed) || 'Godot'} is now the default.`, items: await list() };
  }

  return { list, add, remove, setDefault, added };
}
