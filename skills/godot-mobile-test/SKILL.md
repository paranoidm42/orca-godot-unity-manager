---
name: godot-mobile-test
description: Build, run and phone-test Godot and Unity games through the Godot/Unity Manager Orca plugin (APK/AAB/Web builds, phones on USB or Wi-Fi, phones or emulators on the user's SSH servers, install/launch, screenshots, taps, logcat, Unity compile check and .unitypackage files). Use when asked to test on the phone or emulator ("telefon testi", "test on device"), to connect a phone over Wi-Fi, to build a Unity game, or to check a Unity project's code without opening Unity.
---

# Godot/Unity Manager

Godot/Unity Manager (plugin key `paranoidm42.remote-ops` when installed from git, `local.remote-ops` as a dev plugin) controls the devices and the build. `adb` drives the running game.

```powershell
$orca = 'orca'   # or the full path to orca.exe
$adb = 'adb'   # or the full path to adb.exe
& $orca plugin dev request local.remote-ops <method> --data '<json>' --timeout-ms 120000
```

Start with `game.projects`: `activePath` is the project every command uses, and its entry's `engine` is `godot` or `unity`. Change it with `game.selectProject` only when the user means another project, because their panel follows it.

## Plugin methods

| Method | `--data` | Does |
|---|---|---|
| `android.inspect` | `{}` | Connected devices; re-attaches device-server phones |
| `android.connect` | `{"address":"192.168.1.50:5555"}` | `adb connect`; returns `serial` |
| `phones.pair` | `{"id":"<id from phones.list>","code":"123456"}` | Android 11+ pairing. The user opens Wireless debugging > Pair device with pairing code and tells you the 6 digits; the port is found by itself, then the phone is connected |
| `android.goWireless` | `{"serial":"…"}` | Switch a USB phone to Wi-Fi adb; returns the new `serial` |
| `android.build` / `android.buildAab` (Godot only) | `{}` or `{"versionName":"1.0","versionCode":"12"}` | Start a debug APK / release AAB export; returns at once. A version is written into the export preset |
| `android.job` | `{}` | Build progress. Poll until `job.running` is false (this also keeps the plugin worker alive), then check `job.ok` |
| `android.install` | `{"serial":"…"}` | Install that APK |
| `android.package` | `{"action":"launch","serial":"…"}`, `"stop"`, `"uninstall"` | Control the installed game |
| `android.screencap` | `{"serial":"…"}` | Save a screenshot to the user's Downloads; the message holds the path |
| `game.projects` / `game.selectProject` | `{}` / `{"path":"…"}` | Pick the active project |
| `phones.list` / `phones.connect` | `{}` / `{"id":"…"}` | Every known phone: connected, saved, `unpaired` (needs `phones.pair` first), nearby, unauthorized, offline |
| `game.run` / `game.restartGodot` / `game.stop` | `{"mode":"gles3"}` or `"vulkan"` / `{}` / `{"id":"godot-gles3"}` | Run the Godot game on this PC. Ask first when the user is at the PC: a window opens |
| `work.cancel` | `{"name":"android.build"}` | Stop running work; `work.cancellable` lists the names |
| `godot.requirements.status` / `godot.requirements.install` | `{}` / `{"target":"web"}` | Export templates, build template, JDK, SDK. Ask before installing; poll `godot.requirements.job` |
| `hosts.list` | `{}` | Saved device servers and connected devices |
| `hosts.add` / `hosts.remove` | `{"target":"user@host"}` | Manage servers |
| `hosts.scan` | `{"target":"user@host"}` | Devices attached to adb on that server |
| `hosts.connect` / `hosts.disconnect` | `{"target":"user@host","serial":"…"}` | Make a device local (`localSerial`, e.g. `127.0.0.1:16000`) or release it |

Check `ok` and `message` in every result. `uninstall` deletes the game's save data: only run it when asked.

A connected device can drop out of `adb devices` when the local adb server restarts (a Godot export does this). Run `android.inspect` to re-attach it; do not `adb kill-server`.

## Unity projects

Unity never has to be opened. Add `"root":"<project>"` to name a project other than the active one.

| Method | `--data` | Does |
|---|---|---|
| `unity.build` | `{"format":"apk"}`, `"aab"` or `"web"`; optional `development`, `versionName`, `versionCode`, `outputDir` | Start a build; returns at once |
| `unity.buildJob` / `unity.buildCancel` | `{}` | Poll every 10-15 s until `job.running` is false (a cold build takes 15 min or more); then report `job.message`, and `job.hint` on failure |
| `unity.play.start` / `unity.play.job` / `unity.play.stop` | `{}` or `{"orientation":"portrait"}` / `{}` / `{}` | Run the game in its own window without opening Unity. The first run of a project takes about 10 min, later ones seconds; poll the job |
| `web.serve` | `{"action":"start"}` / `"stop"` | Serve the Web build on `127.0.0.1` |
| `unity.editor.status` | `{}` | `closed`, `starting`, `ready` (background Editor) or `window` (the user has it open) |
| `unity.editor.open` | `{}` or `{"play":true}` | Open Unity in a window for the user, optionally in Play mode. It closes a background Editor first |
| `unity.editor.start` / `unity.editor.stop` | `{}` | Background Editor, ready in 30-50 s. Poll the status |
| `unity.editor.compile` | `{}` | Compile errors with file and line; needs `ready` |
| `unity.editor.console` | `{}` | Latest console entries; needs `ready` |
| `unity.package.inspect` | `{"file":"C:/x.unitypackage"}` | List the files in a package |
| `unity.package.import` | `{"file":"…","confirmed":true}` | Import it into the project |
| `unity.package.export` | `{"paths":["Assets/Art"],"output":"C:/x.unitypackage"}` | Export assets |
| `unity.package.job` | `{}` | Progress of the import or export |

- After changing C# files, check them: `unity.editor.start` if needed, `unity.editor.compile`, fix, repeat. Stop the Editor when finished, but only if you started it.
- A build needs the Editor closed. Stop a background Editor first; when the state is `window`, ask the user to close Unity. Never kill it.
- `needsConsent` or `needsPipeline` in a result means a package would be added to the user's project. Ask, and only then resend with `"acceptHelper":true` (build) or `"consentPipeline":true` (Editor).
- A `.unitypackage` can contain code that runs in the Editor. Inspect it, tell the user what it holds, and import only after they agree.
- Never ask for keystore passwords or write them anywhere; the user types them in the panel. Never print Unity or Hub process command lines: they contain a sign-in token.
- The phone steps below are the same for both engines. For Unity use `unity.build` with `apk` in place of `android.build`, and `logcat -d -s Unity:V AndroidRuntime:E`.

## Which device

If the user names a device (model, serial or server), use exactly that one; never fall back to another device:

1. `hosts.list`, then `hosts.scan` each server (or the one named). Match on `model` or `serial`.
2. If it has no `localSerial`, `hosts.connect`. Use the returned `localSerial` as `<serial>` everywhere below. If the message asks to approve a prompt on the phone, tell the user and wait.
3. When finished, `hosts.disconnect` only a device you connected. This returns a phone to USB mode.

If it is not found, or several match, say what you found and ask. With no device named, use the one online device from `android.inspect`; if there are several, ask. If there is none, scan the device servers, then ask the user to connect a phone.

## Phone test

1. `android.inspect`. Note what was already running.
2. Use one `serial` with state `device`. Wait for boot:
   `& $adb -s <serial> shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 2; done'`
3. `android.build` (skip if the code did not change), `android.install`, `android.package` launch.
4. Drive and observe. Use these commands directly; do not write your own adb wrapper script.
   - Screenshot (one command, nothing left on the device): `& $adb -s <serial> exec-out screencap -p > <scratchpad>\shot.png`, then look at the file. Needs PowerShell 7.4+ or Git Bash; Windows PowerShell 5.1 corrupts the PNG. `android.screencap` `{"serial":"…"}` is for a screenshot the user wants to keep: it saves to their Downloads folder.
   - Input: `shell input tap X Y`, `shell input swipe X1 Y1 X2 Y2 MS`, `shell input keyevent BACK` (coordinates are screenshot pixels).
   - Logs: `logcat -c` before the test, `logcat -d -s godot:V` after. Report errors and FPS lines.
5. Do "Clean up" below, on success, failure or giving up.

## Clean up

Never leave the apps you opened running: the game, Play Store, a browser, Settings, anything launched with `am start`, `monkey`, a tap or `android.package` launch.

- Before opening an app, check whether it already runs (`& $adb -s <serial> shell pidof <package>`) and keep a list of the ones you started.
- Before the closing reply (and before `hosts.disconnect`), close each of them: `android.package` `{"action":"stop",…}` for the game, `& $adb -s <serial> shell am force-stop <package>` for the rest. Then `shell input keyevent HOME` and delete any files you put in `/sdcard`.
- Ask the user first, naming the app and why, if closing could lose or interrupt something:
  - it was already running before you opened it, or you did not open it;
  - a sign-in, account, consent, payment or purchase screen is in progress;
  - the user still has to do something on it, or asked to see or try it;
  - a download, install, update or upload is running;
  - it holds unsaved input or game progress that stopping would discard.
- No answer means leave it open and say so.
- In the closing reply, say what you closed and what is still open.

`scrcpy` gives a live view if it is installed.
