import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { defaultExec, type Exec } from '../../mirror.ts';
import { LocalZipSource, ZipArchive, createRemoteZipSource, listZipEntries, type FetchLike, type ZipProgress } from '../../zipSource.ts';
import {
  REQUIRED_TEMPLATE_FILES,
  createExportTemplates,
  isTemplateGroup,
  templatesUrl,
  type GodotVersion,
  type TemplateGroup,
} from './exportTemplates.ts';

export type RequirementsTarget = TemplateGroup | 'android-build';

export interface RequirementsGroup {
  group: TemplateGroup;
  installed: boolean;
  present: string[];
  missing: string[];
  /** Bytes to download for this group, or null when unknown. */
  downloadSize: number | null;
}

export interface AndroidBuildStatus {
  /** <root>/android/build exists. */
  buildPresent: boolean;
  buildDir: string;
  /** Trimmed contents of <root>/android/.build_version, or null. */
  buildVersion: string | null;
  versionMatches: boolean;
  installed: boolean;
  /** android_source.zip found in the export-template folder. */
  sourceZip: string | null;
  canInstall: boolean;
}

export interface ToolPathStatus {
  path: string | null;
  hint: string | null;
}

export interface GodotRequirementsStatus {
  godotVersion: GodotVersion | null;
  executable: string;
  templatesDir: string | null;
  groups: RequirementsGroup[];
  androidBuild: AndroidBuildStatus;
  jdk: ToolPathStatus;
  androidSdk: ToolPathStatus;
  job: RequirementsJob;
}

export interface RequirementsJob {
  running: boolean;
  target: RequirementsTarget | null;
  startedAt: number;
  finishedAt: number;
  ok: boolean;
  message: string;
  progress: { entryDone: number; totalDone: number; totalSize: number; percent: number } | null;
}

export interface RequirementsDeps {
  godotDataDir: string;
  env?: NodeJS.ProcessEnv;
  exec?: Exec;
  fetchFn?: FetchLike;
  baseUrl?: string;
  exists?: (p: string) => boolean;
  now?: () => number;
}

export function defaultGodotDataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (process.platform === 'win32') return env.APPDATA ? join(env.APPDATA, 'Godot') : '';
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Godot');
  return join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'godot');
}

/** Any version folder under export_templates/ holds the group's files (cheap, no exe run). */
export function templateGroupPresent(godotDataDir: string, group: TemplateGroup): boolean {
  const base = join(godotDataDir, 'export_templates');
  try {
    return readdirSync(base, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .some((e) => REQUIRED_TEMPLATE_FILES[group].every((f) => existsSync(join(base, e.name, f))));
  } catch {
    return false;
  }
}

function parseTresPath(text: string, key: string): string | null {
  const m = text.match(new RegExp(`${key}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"`));
  if (!m) return null;
  return m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim() || null;
}

const JDK_HINT = 'Set the JDK path in the Godot editor (Editor Settings > Export > Android > Java SDK Path), then press Recheck in Global settings.';
const SDK_HINT = 'Set the Android SDK path in the Godot editor (Editor Settings > Export > Android > Android SDK Path), then press Recheck in Global settings.';

/** JDK / Android SDK from the newest editor_settings-4.x.tres whose stored path exists. */
export function editorToolPaths(godotDataDir: string, exists: (p: string) => boolean = existsSync): { jdk: ToolPathStatus; androidSdk: ToolPathStatus } {
  let files: string[] = [];
  try {
    files = readdirSync(godotDataDir)
      .filter((n) => /^editor_settings-4.*\.tres$/i.test(n))
      .map((n) => join(godotDataDir, n))
      .sort((a, b) => {
        try { return statSync(b).mtimeMs - statSync(a).mtimeMs; } catch { return 0; }
      });
  } catch { /* no data dir yet */ }
  const find = (key: string, hint: string): ToolPathStatus => {
    for (const file of files) {
      let text = '';
      try { text = readFileSync(file, 'utf8'); } catch { continue; }
      const p = parseTresPath(text, key);
      if (p && exists(p)) return { path: p, hint: null };
    }
    return { path: null, hint };
  };
  return {
    jdk: find('export/android/java_sdk_path', JDK_HINT),
    androidSdk: find('export/android/android_sdk_path', SDK_HINT),
  };
}

function androidBuildStatus(root: string, templatesDir: string | null, version: GodotVersion | null, exists: (p: string) => boolean): AndroidBuildStatus {
  const androidDir = root ? join(root, 'android') : '';
  const buildDir = androidDir ? join(androidDir, 'build') : '';
  let buildVersion: string | null = null;
  if (androidDir) {
    try { buildVersion = readFileSync(join(androidDir, '.build_version'), 'utf8').trim() || null; } catch { /* missing */ }
  }
  const versionMatches = !!version && !!buildVersion && (buildVersion === version.folder || buildVersion === version.version);
  const buildPresent = !!buildDir && exists(buildDir);
  const sourceZip = templatesDir ? join(templatesDir, 'android_source.zip') : null;
  return {
    buildPresent,
    buildDir,
    buildVersion,
    versionMatches,
    installed: buildPresent && versionMatches,
    sourceZip: sourceZip && exists(sourceZip) ? sourceZip : null,
    canInstall: !!root && !buildPresent && !!sourceZip && exists(sourceZip),
  };
}

export function createGodotRequirements(deps: RequirementsDeps): {
  status(root: string, exe?: string): Promise<GodotRequirementsStatus>;
  install(root: string, exe: string | undefined, target: string): { ok: boolean; message: string; job: RequirementsJob };
  installAndroidBuild(root: string, exe?: string): Promise<{ ok: boolean; message: string }>;
  cancel(): { ok: boolean; message: string };
  job(): RequirementsJob;
} {
  const exec = deps.exec ?? defaultExec;
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? existsSync;
  const now = deps.now ?? Date.now;
  let activeTemplates: ReturnType<typeof createExportTemplates> | null = null;
  let job: RequirementsJob = { running: false, target: null, startedAt: 0, finishedAt: 0, ok: false, message: '', progress: null };

  const templatesFor = (exe?: string) =>
    createExportTemplates({ godotDataDir: deps.godotDataDir, godotPath: exe || undefined, env, exec, fetchFn: deps.fetchFn, baseUrl: deps.baseUrl });

  // Only the wanted files are downloaded, so the size comes from the archive's own list, read once per version.
  const entrySizes = new Map<string, Map<string, number>>();
  const downloadSizes = async (v: GodotVersion): Promise<Map<string, number> | null> => {
    const known = entrySizes.get(v.folder);
    if (known) return known;
    try {
      const entries = await listZipEntries(createRemoteZipSource(templatesUrl(v, deps.baseUrl), deps.fetchFn), { signal: AbortSignal.timeout(8000) });
      const sizes = new Map(entries.map((e) => [e.name.replace(/^templates\//, ''), e.compressedSize]));
      entrySizes.set(v.folder, sizes);
      return sizes;
    } catch {
      return null;
    }
  };

  const status = async (root: string, exe?: string): Promise<GodotRequirementsStatus> => {
    const tpl = templatesFor(exe);
    const st = await tpl.status();
    const sizes = st.version && st.groups.some((g) => !g.installed) ? await downloadSizes(st.version) : null;
    const tools = editorToolPaths(deps.godotDataDir, exists);
    return {
      godotVersion: st.version,
      executable: exe ?? '',
      templatesDir: st.dir,
      groups: st.groups.map((g) => ({ ...g, downloadSize: sizes && REQUIRED_TEMPLATE_FILES[g.group].reduce((sum, f) => sum + (sizes.get(f) ?? 0), 0) })),
      androidBuild: androidBuildStatus(root ?? '', st.dir, st.version, exists),
      jdk: tools.jdk,
      androidSdk: tools.androidSdk,
      job,
    };
  };

  const installAndroidBuild = async (root: string, exe?: string): Promise<{ ok: boolean; message: string }> => {
    const st = await templatesFor(exe).status();
    const ab = androidBuildStatus(root ?? '', st.dir, st.version, exists);
    if (!root) return { ok: false, message: 'Select a Godot project folder first.' };
    if (!st.version) return { ok: false, message: 'Godot executable not found or its version could not be read.' };
    if (ab.buildPresent) return { ok: false, message: `Android build template already exists at ${ab.buildDir}. Delete android/build to reinstall.` };
    if (!ab.sourceZip) return { ok: false, message: 'android_source.zip is missing. Install the Android export templates first, then install the build template.' };
    const androidDir = join(root, 'android');
    // Unpacked next to the target and renamed, so a failure never leaves a half-filled android/build.
    const partial = join(androidDir, '.build-partial');
    try {
      rmSync(partial, { recursive: true, force: true });
      mkdirSync(partial, { recursive: true });
      await (await ZipArchive.open(new LocalZipSource(ab.sourceZip))).extractAll(partial);
      writeFileSync(join(partial, '.gdignore'), '');
      if (process.platform !== 'win32' && existsSync(join(partial, 'gradlew'))) chmodSync(join(partial, 'gradlew'), 0o755);
      renameSync(partial, ab.buildDir);
      writeFileSync(join(androidDir, '.build_version'), st.version.folder);
    } finally {
      rmSync(partial, { recursive: true, force: true });
    }
    return { ok: true, message: `Installed Android build template for Godot ${st.version.folder} into ${ab.buildDir}` };
  };

  const install = (root: string, exe: string | undefined, target: string): { ok: boolean; message: string; job: RequirementsJob } => {
    if (job.running) return { ok: false, message: 'A requirements install is already running.', job };
    const isBuild = target === 'android-build';
    if (!isBuild && !isTemplateGroup(target)) return { ok: false, message: `Unknown requirements target: ${target}`, job };
    job = { running: true, target: target as RequirementsTarget, startedAt: now(), finishedAt: 0, ok: false, message: `Installing ${target}…`, progress: null };
    void (async () => {
      try {
        let r: { ok: boolean; message: string };
        if (isBuild) {
          r = await installAndroidBuild(root, exe);
        } else {
          const tpl = templatesFor(exe);
          activeTemplates = tpl;
          r = await tpl.install(target as TemplateGroup, {
            onProgress: (p: ZipProgress) => {
              job = { ...job, progress: { entryDone: p.entryDone, totalDone: p.totalDone, totalSize: p.totalSize, percent: p.totalSize > 0 ? Math.min(100, Math.round((p.totalDone / p.totalSize) * 100)) : 0 } };
            },
          });
        }
        job = { ...job, running: false, finishedAt: now(), ok: r.ok, message: r.message, progress: r.ok ? { entryDone: 0, totalDone: 0, totalSize: 0, percent: 100 } : job.progress };
      } catch (err) {
        job = { ...job, running: false, finishedAt: now(), ok: false, message: err instanceof Error ? err.message : String(err) };
      } finally {
        activeTemplates = null;
      }
    })();
    return { ok: true, message: `Installing ${target}…`, job };
  };

  const cancel = (): { ok: boolean; message: string } => {
    if (!job.running) return { ok: false, message: 'No requirements install is running.' };
    activeTemplates?.cancel();
    return { ok: true, message: 'Cancelling install…' };
  };

  return { status, install, installAndroidBuild, cancel, job: () => job };
}

export default createGodotRequirements;
