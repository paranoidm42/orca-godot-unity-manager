import type { FailureHint } from '../../protocol'

const LICENSE_RE = /No valid Unity Editor license|Unity has not been activated|No ULF license found|LicensingClient has failed validation and is not usable/i

export function isImportantUnityLine(line: string): boolean {
  if (/Access token is unavailable|Curl error|debugger-agent:|LogAssemblyErrors/.test(line)) return false
  if (/error CS\d{4}/.test(line)) return true
  if (/\[UnityBuilder\]/.test(line)) return true
  if (/Aborting batchmode/.test(line)) return true
  if (/BuildFailedException/.test(line)) return true
  if (/Error building Player/.test(line)) return true
  if (/Build Finished, Result: Failure/.test(line)) return true
  if (/Scripts have compiler errors/.test(line)) return true
  if (/FAILURE: Build failed/.test(line)) return true
  if (/^\s*\* What went wrong/.test(line)) return true
  if (/CommandInvokationFailure/.test(line)) return true
  if (/Gradle build failed/i.test(line)) return true
  if (/another Unity instance is running/i.test(line)) return true
  if (LICENSE_RE.test(line)) return true
  if (/Exception:/.test(line)) return true
  if (/^\s*(Error|ERROR)\b/.test(line)) return true
  return false
}

export function isUnityErrorLine(line: string): boolean {
  if (/error CS\d{4}/.test(line)) return true
  if (/\[UnityBuilder\] ERROR/.test(line)) return true
  if (/BuildFailedException/.test(line)) return true
  if (/Error building Player/.test(line)) return true
  if (/FAILURE: Build failed/.test(line)) return true
  if (/CommandInvokationFailure/.test(line)) return true
  if (/another Unity instance is running/i.test(line)) return true
  if (LICENSE_RE.test(line)) return true
  return false
}

export function parseMarkers(text: string): { appId: string; ok: boolean; output: string; bytes: number; errorCode: string; errorText: string } {
  let appId = ''
  let ok = false
  let output = ''
  let bytes = 0
  let errorCode = ''
  let errorText = ''
  for (const line of text.split('\n')) {
    const appIdMatch = /\[UnityBuilder\] APPID=(\S+)/.exec(line)
    if (appIdMatch) { appId = appIdMatch[1]; continue }
    const resultMatch = /\[UnityBuilder\] RESULT ok=(\d+) output=(.*?) bytes=(\d+)/.exec(line)
    if (resultMatch) {
      ok = resultMatch[1] === '1'
      output = resultMatch[2]
      bytes = parseInt(resultMatch[3], 10)
      continue
    }
    if (!errorCode) {
      const errorMatch = /\[UnityBuilder\] ERROR (\S+): (.*)/.exec(line)
      if (errorMatch) {
        errorCode = errorMatch[1]
        errorText = errorMatch[2]
      }
    }
  }
  return { appId, ok, output, bytes, errorCode, errorText }
}

export function compileErrors(text: string, max = 5): string[] {
  const re = /^(.*\.cs)\((\d+),(\d+)\): error (CS\d{4}): (.*)$/gm
  const seen = new Set<string>()
  const out: string[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const formatted = `${m[1]}:${m[2]} ${m[4]} ${m[5]}`.trim().slice(0, 300)
    if (seen.has(formatted)) continue
    seen.add(formatted)
    out.push(formatted)
    if (out.length >= max) break
  }
  return out
}

export function summarizeFailure(log: string, errors: string[], exitCode: number): FailureHint {
  const searchText = errors.join('\n') + '\n' + log
  const markers = parseMarkers(log)
  const lines = searchText.split('\n')

  const firstLine = (...patterns: RegExp[]): string => {
    for (const line of lines) {
      for (const re of patterns) {
        if (re.test(line)) return line.trim().slice(0, 300)
      }
    }
    return ''
  }

  const make = (title: string, what: string, todo: string): FailureHint => {
    const raw = log.split('\n').filter((l) => l.trim() !== '').slice(-20).join('\n').slice(0, 4000)
    return { title, what: what.slice(0, 300), todo, raw }
  }

  const r1 = /another Unity instance is running|It looks like another Unity instance/i
  if (r1.test(searchText)) {
    return make('Project is open in Unity', firstLine(r1), 'Close the Unity Editor for this project, then build again.')
  }

  if (LICENSE_RE.test(searchText)) {
    return make('Unity license problem', firstLine(LICENSE_RE), 'Open Unity Hub, sign in, and check Preferences > Licenses. Then build again.')
  }

  const compile = compileErrors(searchText)
  if (compile.length > 0 || /Scripts have compiler errors/.test(searchText)) {
    const what = compile.length > 0 ? compile.join('\n') : 'Unity reported compiler errors.'
    return make('Script compile errors', what, 'Fix these errors in your scripts, then build again.')
  }

  const r4 = /executeMethod class.*could not be found|Invalid -executeMethod/
  if (r4.test(searchText)) {
    return make('Build helper not loaded', firstLine(r4), 'Scripts may not compile, or the helper package was removed. Fix compile errors or build again to re-add the helper.')
  }

  const hasModuleMissing = markers.errorCode === 'module-missing' || /\[UnityBuilder\] ERROR module-missing/.test(searchText)
  const hasNotSupported = /is not supported/i.test(searchText)
  const hasBuildTarget = /Build target/i.test(searchText)
  const hasUnsupported = /build target was unsupported/i.test(searchText)
  if (hasModuleMissing || (hasNotSupported && hasBuildTarget) || hasUnsupported) {
    const what = firstLine(/module-missing/, /is not supported/i, /build target was unsupported/i)
    return make('Build Support module missing', what, 'Install the platform module in Unity Hub (Installs > your version > Add modules).')
  }

  const r6 = /Unable to locate Android SDK|Android SDK not found|JDK not found|Java Development Kit|NDK not found|Unable to detect NDK/i
  if (r6.test(searchText)) {
    return make('Android toolchain missing', firstLine(r6), 'Add "Android SDK & NDK Tools" and "OpenJDK" in Unity Hub, or set paths in Unity Preferences > External Tools.')
  }

  const r7 = /Keystore was tampered with|password was incorrect|Can not sign the application|please provide passwords|Unable to sign/
  if (r7.test(searchText)) {
    return make('Keystore password problem', firstLine(r7), 'Enter the correct keystore and key alias passwords, then build again.')
  }

  const r8 = /INSTALL_FAILED|Gradle build failed|FAILURE: Build failed|CommandInvokationFailure/
  if (r8.test(searchText)) {
    let what = ''
    const idx = lines.findIndex((l) => /^\s*\* What went wrong/.test(l))
    if (idx >= 0) {
      for (let i = idx + 1; i < lines.length; i++) {
        if (lines[i].trim() !== '') { what = lines[i].trim().slice(0, 300); break }
      }
    }
    if (!what) what = firstLine(r8)
    return make('Gradle build failed', what, 'Read the Gradle error above; open the project in Unity once if dependencies are missing.')
  }

  const hasPkgError = /An error occurred while resolving packages/.test(searchText)
  const hasPkgManager = /Package Manager/.test(searchText)
  const hasErrWord = /error/i.test(searchText)
  if (hasPkgError || (hasPkgManager && hasErrWord)) {
    return make('Package resolution failed', firstLine(/An error occurred while resolving packages/, /Package Manager/i), 'Open the project in the Unity Editor once so packages resolve, then build again.')
  }

  if (markers.errorCode === 'no-scenes' || /\[UnityBuilder\] ERROR no-scenes/.test(searchText)) {
    return make('No scenes to build', firstLine(/\[UnityBuilder\] ERROR no-scenes/), 'Add at least one enabled scene in File > Build Profiles > Scene List.')
  }

  if (exitCode !== 0 && exitCode !== 1) {
    return make('Unity crashed', `Unity exited with code ${exitCode}.`, 'Check the last log lines; try again or open the project in the Editor.')
  }

  const what12 = errors[0] || markers.errorText || 'Unity did not report a reason.'
  return make('Build failed', what12, 'See the console output for details.')
}
