import type { ConfigSource, ProjectConfig, ProjectKey } from './configResolver'
import type { ToolName } from './toolDetector'
import type { EngineId, EngineSuggestion } from './engines/engine'
import type { BaseResult, CleanResult, EditorsResult, HealthResult, InstallResult, InspectResult, LicensesResult, ModulesResult, SizeResult } from './engines/unity/unityProjects'
import type { HelperRemoveResult, HelperStatus, UnityBuildJob, UnityBuildResult } from './engines/unity/unityBuild'
import type { UnityCompileResult, UnityConsoleResult, UnityEditorStartResult, UnityEditorStatus } from './engines/unity/unityEditor'
import type { UnityPackageInspectResult, UnityPackageJob, UnityPackageOperationResult } from './engines/unity/unityPackages'
import type { GodotRequirementsStatus, RequirementsJob } from './engines/godot/requirements'
import type { UnityPlayJob } from './engines/unity/unityPlay'
import type { PlayScenesInfo } from './playScenes'
export type { PlayScenesInfo }
export type { GodotRequirementsStatus, RequirementsJob }
export type { UnityPackageInspectResult, UnityPackageJob, UnityPackageOperationResult }
export type { UnityPlayJob }
export type { HelperRemoveResult, HelperStatus, UnityBuildJob, UnityBuildResult }
export type { UnityCompileResult, UnityConsoleResult, UnityEditorStartResult, UnityEditorStatus }
export type { BaseResult, CleanResult, EditorsResult, HealthResult, InstallResult, InspectResult, LicensesResult, ModulesResult, SizeResult }

export interface ProjectEntry {
  path: string
  label: string
  branch: string
  source: 'worktree' | 'recent' | 'configured'
  active: boolean
  hasProjectFile: boolean
  engine: EngineId | null
  mainPath?: string
}

export type PickFileKind = 'unitypackage' | 'godot' | 'adb' | 'scrcpy'
export type PrereqGroup = 'general' | 'godot' | 'unity'

export interface ProjectResolution {
  projects: ProjectEntry[]
  activePath: string
  branch: string
  remote?: string
  branches?: string[]
  dirty?: number
  serverTarget?: string
  readOnly?: boolean
  serverWorktrees?: { path: string; branch: string; current: boolean }[]
}

export interface GodotProjectState {
  projectRoot: string
  projectFileExists: boolean
  userDataDir: string
  userDataError: string
}

export interface ToolStatus { name: ToolName; path: string; source: 'configured' | 'detected' | 'none'; configured: string; detected: string; exists: boolean }
export type ToolsInfo = Record<ToolName, ToolStatus>
export interface PresetSummary { name: string; platform: string }
export interface TestSuiteInfo { id: string; label: string }
export interface ProjectTestsInfo { runner: 'gdunit4' | 'gut' | null; runnerLabel: string; suites: TestSuiteInfo[] }
export interface ProjectConfigInfo {
  projectRoot: string
  hasProject: boolean
  values: ProjectConfig
  sources: Record<ProjectKey, ConfigSource>
  discovered: Partial<ProjectConfig>
  override: Partial<ProjectConfig>
  overrideError: string
  presets: PresetSummary[]
  tests: ProjectTestsInfo
  userDirError: string
}
export interface UserFileInfo { rel: string; size: number; modified: number }
export interface SnapshotInfo { id: string; name: string; kind: 'named' | 'fresh-run' | 'pre-restore'; createdAt: number; fileCount: number; bytes: number }
export interface SaveInfo { projectRoot: string; userDir: string; error: string; files: UserFileInfo[]; fileTotal?: number; snapshots: SnapshotInfo[]; blocker: string }
export interface SaveResult { ok: boolean; message: string; save?: SaveInfo; safetyId?: string }

export interface GodotSummary {
  passed: number
  errors: number
  failures: number
  orphans: number
}

export interface FpsSample {
  fps: number
  at: number
}

export interface GameProcess {
  id: string
  label: string
  status: 'running' | 'exited'
  exitCode?: number
  summary?: GodotSummary
  fpsSamples: FpsSample[]
}

export interface GameOutput {
  id: string
  stream: 'stdout' | 'stderr' | 'system'
  text: string
  at: number
}

export interface AndroidDevice {
  serial: string
  state: string
  model: string
}

export interface HostDevice {
  serial: string
  state: string
  model: string
  localSerial: string | null
  localState: string | null
}

export interface HostLink {
  target: string
  serial: string
  localPort: number
  remoteHost: string
  remotePort: number
  forwarded: boolean
  switched: boolean
}

export interface AndroidState {
  connected: boolean
  devices: AndroidDevice[]
  scrcpyAvailable: boolean
  keepAwake: boolean
  adbFound?: boolean
  godotFound?: boolean
  /** Godot Android export templates missing (all version folders checked). */
  templatesMissing?: boolean | null
  hasApk?: boolean
  hasAppId?: boolean
}

export interface AndroidBuildJob {
  artifact: 'apk' | 'aab'
  running: boolean
  startedAt: number
  finishedAt: number /* 0 while running */
  ok: boolean
  message: string
}

export interface AndroidVersion {
  name: string
  code: string
}

export interface FailureHint {
  title: string
  what: string
  todo: string
  raw: string
}

export interface OperationResult {
  ok: boolean
  message: string
  state?: GodotProjectState
  process?: GameProcess
}

export interface AndroidResult {
  ok: boolean
  message: string
  state?: AndroidState
  image?: string
}

export interface WebFileInfo {
  name: string
  size: number
  modified: number
}

export interface WebBuildJob {
  running: boolean
  startedAt: number
  /** 0 while running. */
  finishedAt: number
  ok: boolean
  message: string
  hint: FailureHint | null
  /** true when the user's Custom Web build command ran instead of the Godot export. */
  script: boolean
}

export interface WebState {
  projectRoot: string
  outputDir: string
  preset: string
  /** null when there is no Godot project to check. */
  presetFound: boolean | null
  presetNames: string[]
  /** null when it cannot be determined. */
  templatesMissing: boolean | null
  built: boolean
  files: WebFileInfo[]
  serving: boolean
  url: string
  runner: 'godot-web' | 'custom-web' | 'unity-web'
  customCommand: string
  script: boolean
  job: WebBuildJob | null
}

export interface WebResult {
  ok: boolean
  message: string
  state?: WebState
  hint?: FailureHint
}

declare module 'orca' {
  interface PluginRequests {
    'game.projects': { output: ProjectResolution }
    'game.pickFolder': { output: { ok: boolean; path: string; message: string } }
    'game.pickFile': { input: { kind?: PickFileKind }; output: { ok: boolean; path: string; message: string } }
    'game.switchBranch': { input: { branch: string }; output: { ok: boolean; message: string } }
    'game.selectProject': { input: { path: string; engine?: EngineId }; output: { ok: boolean; message: string; needsEngine?: EngineId[]; suggestions?: EngineSuggestion[] } }
    'project.rename': { input: { path: string; name: string }; output: { ok: boolean; message: string } }
    'project.forget': { input: { path: string }; output: { ok: boolean; message: string } }
    'project.trash': { input: { path: string; confirm: string }; output: { ok: boolean; message: string } }
    'work.cancellable': { output: { names: string[] } }
    'work.cancel': { input: { name: string }; output: { ok: boolean; message: string; name: string; cancelled: boolean } }
    'tools.detect': { input: { rescan?: boolean }; output: ToolsInfo }
    'tools.godots': { output: { items: Array<{ path: string; version: string; default: boolean; added: boolean }>; selected: string } }
    'godots.add': { input: { path: string }; output: { ok: boolean; message: string; items: Array<{ path: string; version: string; default: boolean; added: boolean }> } }
    'godots.remove': { input: { path: string }; output: { ok: boolean; message: string; items: Array<{ path: string; version: string; default: boolean; added: boolean }> } }
    'godots.setDefault': { input: { path: string }; output: { ok: boolean; message: string; items: Array<{ path: string; version: string; default: boolean; added: boolean }> } }
    'project.setGodot': { input: { path: string }; output: { ok: boolean; message: string; selected: string } }
    'prereq.status': { output: { platform: string; items: Array<{ id: string; label: string; installed: boolean; detail: string; canInstall: boolean; hint: string; group: PrereqGroup }> } }
    'skill.status': { output: { available: boolean; targets: Array<{ id: string; label: string; file: string; installed: boolean; upToDate: boolean }> } }
    'skill.install': { input: { id?: string }; output: { ok: boolean; message: string } }
    'skill.installServer': { input: { target: string }; output: { ok: boolean; message: string } }
    'skill.serverStatus': { input: { target: string }; output: { target: string; status: 'missing' | 'outdated' | 'current'; ok: boolean; message: string } }
    'prereq.install': { input: { id: string }; output: { ok: boolean; message: string } }
    'project.config': { output: ProjectConfigInfo }
    'project.saveOverride': { input: { values: Partial<ProjectConfig> }; output: { ok: boolean; message: string; config?: ProjectConfigInfo } }
    'save.inspect': { output: SaveInfo }
    'save.snapshot': { input: { name: string }; output: SaveResult }
    'save.restore': { input: { id: string; mode: 'overwrite' | 'full'; confirmed: boolean }; output: SaveResult }
    'save.delete': { input: { id: string }; output: SaveResult }
    'game.inspect': { output: GodotProjectState }
    'game.run': { input: { mode: 'gles3' | 'vulkan' | 'editor' | 'import' }; output: OperationResult }
    'play.scenes': { input?: { root?: string }; output: PlayScenesInfo & { root: string } }
    'play.setScene': { input: { scene: string; root?: string }; output: { ok: boolean; message: string } }
    'godot.autoImport': { input: { enabled?: boolean }; output: { enabled: boolean } }
    'project.trust': { input: { trusted?: boolean }; output: { state: 'ask' | 'trusted' | 'declined' } }
    'game.restartGodot': { output: OperationResult }
    'game.freshRun': { input: { confirmed: boolean; files: string[] }; output: SaveResult }
    'game.test': { input: { suite: string }; output: OperationResult }
    'game.stop': { input: { id: string }; output: OperationResult }
    'game.processes': { output: { processes: GameProcess[] } }
    'game.copyOutput': { input: { text: string }; output: { ok: boolean; message: string } }
    'android.inspect': { input: { serial?: string }; output: AndroidState }
    'android.build': { input: { versionName?: string; versionCode?: string; outputDir?: string }; output: AndroidResult }
    'android.buildAab': { input: { versionName?: string; versionCode?: string; outputDir?: string }; output: AndroidResult }
    'android.job': { output: { job: AndroidBuildJob | null; version: AndroidVersion | null; outputDir?: string } }
    'android.install': { input: { serial?: string }; output: AndroidResult }
    'android.package': { input: { action: 'launch' | 'stop' | 'uninstall'; serial?: string }; output: AndroidResult }
    'android.scrcpy': { input: { serial?: string }; output: AndroidResult }
    'android.upload': { input: { id: string; serial: string; name: string; size: number; offset: number; data: string; modified?: number }; output: { ok: boolean; message: string; state: 'receiving' | 'working' | 'done' | 'failed'; received: number; direct?: boolean } }
    'android.uploadStatus': { input: { id: string }; output: { ok: boolean; message: string; state: 'receiving' | 'working' | 'done' | 'failed'; received: number; direct?: boolean } }
    'android.uploadCancel': { input: { id: string }; output: { ok: boolean; message: string; state: 'receiving' | 'working' | 'done' | 'failed'; received: number; direct?: boolean } }
    'android.connect': { input: { address: string }; output: { ok: boolean; message: string; serial?: string } }
    'android.pair': { input: { address: string; code: string }; output: { ok: boolean; message: string; serial?: string } }
    'android.goWireless': { input: { serial: string }; output: { ok: boolean; message: string; serial?: string } }
    'phones.list': { output: { phones: { id: string; name: string; address: string; serial: string; pairing: string; kind: 'usb' | 'wifi' | 'server' | 'emulator'; state: 'connected' | 'saved' | 'unpaired' | 'nearby' | 'unauthorized' | 'offline'; connected: boolean }[] } }
    'phones.pair': { input: { id: string; code: string }; output: { ok: boolean; message: string; serial?: string } }
    'phones.connect': { input: { address?: string; id?: string }; output: { ok: boolean; message: string; serial?: string } }
    'phones.forget': { input: { address: string }; output: { ok: boolean; message: string } }
    'android.screencap': { input: { serial?: string }; output: AndroidResult }
    'android.keepAwake': { input: { enabled: boolean; serial?: string }; output: AndroidResult }
    'android.logcat': { input: { enabled: boolean; serial?: string }; output: AndroidResult }
    'hosts.list': { output: { hosts: string[]; links: HostLink[]; names: Record<string, string> } }
    'hosts.add': { input: { target: string }; output: { ok: boolean; message: string } }
    'hosts.remove': { input: { target: string }; output: { ok: boolean; message: string } }
    'hosts.scan': { input: { target: string }; output: { ok: boolean; message: string; devices: HostDevice[] } }
    'hosts.connect': { input: { target: string; serial: string }; output: { ok: boolean; message: string; localSerial: string | null } }
    'hosts.disconnect': { input: { target: string; serial: string }; output: { ok: boolean; message: string } }
    'hosts.restore': { output: { restored: boolean } }
    'mirror.list': { output: { installed: boolean; installHint: string; defaultRoot: string; mirrors: import('./mirror').MirrorInfo[]; message: string } }
    'mirror.draft': { input: { draft?: { [key: string]: string | boolean } }; output: { draft: unknown } }
    'mirror.add': { input: { target: string; remotePath: string; localPath?: string; mode?: string; exclude?: string }; output: { ok: boolean; message: string; localPath: string | null } }
    'server.connect': { input: { host: string; port?: string; key?: string; jump?: string }; output: { ok: boolean; message: string; target: string; os: 'posix' | 'windows'; home: string } }
    'server.browse': { input: { target: string; os: 'posix' | 'windows'; path?: string }; output: { ok: boolean; message: string; path: string; parent: string; isProject: boolean; engine: EngineId | null; entries: { name: string; path: string; isProject: boolean; engine: EngineId | null }[] } }
    'mirror.exclude': { input: { name: string; exclude: string }; output: { ok: boolean; message: string } }
    'mirror.sync': { input: { name: string }; output: { ok: boolean; message: string } }
    'mirror.retarget': { input: { name: string; remotePath: string }; output: { ok: boolean; message: string } }
    'mirror.pause': { input: { name: string }; output: { ok: boolean; message: string } }
    'mirror.resume': { input: { name: string }; output: { ok: boolean; message: string } }
    'mirror.reset': { input: { name: string }; output: { ok: boolean; message: string } }
    'mirror.remove': { input: { name: string }; output: { ok: boolean; message: string } }
    'web.inspect': { output: WebState }
    'web.build': { output: WebResult }
    'web.serve': { input: { action: 'start' | 'stop' }; output: WebResult }
    'unity.inspect': { input: { root?: string }; output: InspectResult }
    'unity.health': { input: { root?: string }; output: HealthResult }
    'unity.size': { input: { root?: string }; output: SizeResult }
    'unity.cleanPreview': { input: { root?: string }; output: CleanResult }
    'unity.clean': { input: { root?: string; folders?: string[]; confirmed?: string[] }; output: CleanResult }
    'unity.licenses': { output: LicensesResult }
    'unity.editors': { output: EditorsResult }
    'unity.modules': { input: { version: string }; output: ModulesResult }
    'unity.installModules': { input: { version: string; modules?: string[]; acceptEula?: boolean }; output: InstallResult }
    'unity.installPlan': { input: { version: string; modules?: string[] }; output: InstallResult }
    'unity.installJob': { output: import('./engines/unity/unityProjects').UnityInstallJob }
    'unity.build': { input: { root?: string; format: 'apk' | 'aab' | 'web'; development?: boolean; versionName?: string; versionCode?: string; outputDir?: string; keystorePass?: string; keyaliasPass?: string; acceptHelper?: boolean }; output: UnityBuildResult }
    'unity.buildJob': { output: { job: UnityBuildJob | null } }
    'unity.buildCancel': { output: { ok: boolean; message: string } }
    'unity.player': { input: { root?: string }; output: { player: import('./engines/unity/projectSettings').PlayerInfo | null } }
    'unity.play.start': { input: { root?: string; orientation?: 'portrait' | 'landscape' | null }; output: { job: UnityPlayJob | null } }
    'unity.play.stop': { output: { ok: boolean; message: string; job: UnityPlayJob | null } }
    'unity.play.job': { output: { job: UnityPlayJob | null } }
    'unity.play.prepare': { input: { root?: string }; output: { job: UnityPlayJob | null } }
    'unity.play.auto': { input: { enabled?: boolean }; output: { enabled: boolean } }
    'unity.helper.status': { input: { root?: string }; output: HelperStatus }
    'unity.helper.remove': { input: { root?: string }; output: HelperRemoveResult }
    'unity.editor.status': { input: { root?: string }; output: UnityEditorStatus }
    'unity.editor.start': { input: { root?: string; consentPipeline?: boolean }; output: UnityEditorStartResult }
    'unity.editor.open': { input: { root?: string; play?: boolean }; output: UnityEditorStartResult }
    'unity.editor.stop': { input: { root?: string }; output: { ok: boolean; code: string | null; message: string } }
    'unity.editor.compile': { input: { root?: string }; output: UnityCompileResult }
    'unity.editor.console': { input: { root?: string }; output: UnityConsoleResult }
    'unity.package.inspect': { input: { file: string }; output: UnityPackageInspectResult }
    'unity.package.import': { input: { root?: string; file: string; confirmed?: boolean }; output: UnityPackageOperationResult }
    'unity.package.export': { input: { root?: string; paths: string[]; output: string; dependencies?: boolean }; output: UnityPackageOperationResult }
    'unity.package.job': { output: { job: UnityPackageJob } }
    'godot.requirements.status': { output: GodotRequirementsStatus }
    'godot.requirements.install': { input: { target: string; root?: string }; output: { ok: boolean; message: string; job: RequirementsJob } }
    'godot.requirements.cancel': { output: { ok: boolean; message: string } }
    'godot.requirements.job': { output: { job: RequirementsJob } }
  }
  interface PluginPanelEvents {
    'game.output': GameOutput
    'game.process': GameProcess
  }
}
