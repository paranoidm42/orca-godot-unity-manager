import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Exec, defaultExec } from '../../mirror.ts';
import { ZipArchive, createRemoteZipSource, type FetchLike, type ZipProgress } from '../../zipSource.ts';

export type TemplateGroup = 'android' | 'web' | 'windows' | 'linux' | 'macos' | 'ios';
export const TEMPLATE_GROUPS: TemplateGroup[] = ['android', 'web', 'windows', 'linux', 'macos', 'ios'];

/** Files Godot expects in the version folder, per platform group. */
export const REQUIRED_TEMPLATE_FILES: Record<TemplateGroup, string[]> = {
  android: ['android_debug.apk', 'android_release.apk', 'android_source.zip'],
  web: ['web_debug.zip', 'web_release.zip', 'web_nothreads_debug.zip', 'web_nothreads_release.zip'],
  windows: ['windows_debug_x86_64.exe', 'windows_release_x86_64.exe', 'windows_debug_x86_64_console.exe', 'windows_release_x86_64_console.exe'],
  linux: ['linux_debug.x86_64', 'linux_release.x86_64'],
  macos: ['macos.zip'],
  ios: ['ios.zip', 'ios-mono.zip'].slice(0, 1),
};

export interface GodotVersion {
  version: string; // "4.7.2"
  status: string; // "stable"
  mono: boolean;
  raw: string;
  /** Folder under export_templates/, e.g. "4.7.2.stable" or "4.7.2.stable.mono". */
  folder: string;
  /** Release tag segment, e.g. "4.7.2-stable". */
  releaseTag: string;
}

/** Parse `godot --version` output, e.g. "4.7.2.stable.official.x" or "...mono...". */
export function parseGodotVersion(output: string): GodotVersion {
  const raw = (output ?? '').trim().split(/[\r\n]+/).map((s) => s.trim()).find(Boolean) ?? '';
  const m = raw.match(/^(\d+\.\d+(?:\.\d+)?)\.([a-zA-Z]+)(?:\.|$)(.*)$/);
  if (!m) throw new Error(`Cannot parse Godot version from: ${raw || '(empty)'}`);
  const [, version, statusRaw, rest] = m;
  const mono = /\.mono\b/i.test(raw) || /(^|\.)mono(\.|$)/i.test(rest) || raw.toLowerCase().endsWith('.mono');
  const status = statusRaw.toLowerCase();
  return {
    version,
    status,
    mono,
    raw,
    folder: `${version}.${status}${mono ? '.mono' : ''}`,
    releaseTag: `${version}-${status}`,
  };
}
export function isTemplateGroup(s: string): s is TemplateGroup {
  return (TEMPLATE_GROUPS as string[]).includes(s);
}

export function templatesUrl(v: GodotVersion, baseUrl?: string): string {
  const base = (baseUrl ?? `https://github.com/godotengine/godot-builds/releases/download/${v.releaseTag}`).replace(/\/$/, '');
  return `${base}/Godot_v${v.releaseTag}${v.mono ? '_mono' : ''}_export_templates.tpz`;
}

export interface GroupStatus {
  group: TemplateGroup;
  installed: boolean;
  present: string[];
  missing: string[];
}
export interface ExportTemplatesStatus {
  version: GodotVersion | null;
  folder: string | null;
  dir: string | null;
  groups: GroupStatus[];
}

export interface ExportTemplatesDeps {
  /** Directory that contains `export_templates/` (Godot data dir). */
  godotDataDir: string;
  godotPath?: string;
  env?: NodeJS.ProcessEnv;
  exec?: Exec;
  fetchFn?: FetchLike;
  /** Override download base URL (for tests / mirrors). */
  baseUrl?: string;
}

export function createExportTemplates(deps: ExportTemplatesDeps): {
  status(): Promise<ExportTemplatesStatus>;
  install(group: TemplateGroup, opts?: { onProgress?: (p: ZipProgress) => void; signal?: AbortSignal }): Promise<{ ok: boolean; message: string }>;
  cancel(): void;
  readonly running: boolean;
} {
  const exec = deps.exec ?? defaultExec;
  const env = deps.env ?? process.env;
  let controller: AbortController | null = null;

  const version = async (): Promise<GodotVersion> => {
    const r = await exec(deps.godotPath ?? 'godot', ['--version'], env, 30000);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || 'godot --version failed').trim());
    return parseGodotVersion(r.stdout || r.stderr);
  };
  const dirFor = (v: GodotVersion): string => join(deps.godotDataDir, 'export_templates', v.folder);

  const groupStatus = (dir: string, group: TemplateGroup): GroupStatus => {
    const req = REQUIRED_TEMPLATE_FILES[group];
    const present = req.filter((f) => existsSync(join(dir, f)));
    const missing = req.filter((f) => !present.includes(f));
    return { group, installed: missing.length === 0, present, missing };
  };

  const status = async (): Promise<ExportTemplatesStatus> => {
    let v: GodotVersion;
    try {
      v = await version();
    } catch {
      return { version: null, folder: null, dir: null, groups: TEMPLATE_GROUPS.map((g) => groupStatus(join(deps.godotDataDir, 'export_templates', '__none__'), g)) };
    }
    const dir = dirFor(v);
    return { version: v, folder: v.folder, dir, groups: TEMPLATE_GROUPS.map((g) => groupStatus(dir, g)) };
  };

  const install = async (
    group: TemplateGroup,
    opts: { onProgress?: (p: ZipProgress) => void; signal?: AbortSignal } = {},
  ): Promise<{ ok: boolean; message: string }> => {
    if (!isTemplateGroup(group)) return { ok: false, message: `Unknown template group: ${group}` };
    if (controller) return { ok: false, message: 'An export-template install is already running' };
    controller = new AbortController();
    const mine = controller;
    const signal = opts.signal;
    const onAbort = () => mine.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const v = await version();
      const dir = dirFor(v);
      mkdirSync(dir, { recursive: true });
      const archive = await ZipArchive.open(createRemoteZipSource(templatesUrl(v, deps.baseUrl), deps.fetchFn), { signal: mine.signal });
      const wanted = new Set([...REQUIRED_TEMPLATE_FILES[group], 'version.txt']);
      const written = await archive.extractAll(dir, {
        signal: mine.signal,
        onProgress: opts.onProgress,
        filter: (name) => {
          const base = name.replace(/^templates\//, '').split('/').pop() ?? '';
          return name.startsWith('templates/') && wanted.has(base);
        },
        mapName: (name) => name.replace(/^templates\//, ''),
      });
      // version.txt comes inside the .tpz; guarantee it exists with the folder name.
      const vt = join(dir, 'version.txt');
      if (!existsSync(vt)) writeFileSync(vt, `${v.folder}\n`);
      const st = groupStatus(dir, group);
      if (!st.installed) {
        return { ok: false, message: `Templates for ${group} incomplete after install; missing: ${st.missing.join(', ')}` };
      }
      return { ok: true, message: `Installed ${group} export templates for Godot ${v.folder} (${written.length} files)` };
    } catch (err) {
      const aborted = mine.signal.aborted || (err instanceof Error && err.name === 'AbortError');
      return { ok: false, message: aborted ? 'Export-template install cancelled' : err instanceof Error ? err.message : String(err) };
    } finally {
      signal?.removeEventListener('abort', onAbort);
      if (controller === mine) controller = null;
    }
  };

  return {
    status,
    install,
    cancel: () => controller?.abort(),
    get running() {
      return controller !== null;
    },
  };
}
export default createExportTemplates;
