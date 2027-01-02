# Orca Godot/Unity Manager

Godot/Unity Manager is an Orca right-sidebar panel for local Godot and Unity development, with optional Web and Android build controls. It is **zero-config**: it discovers your tools and project settings and only asks for values it cannot find. The Play tab works without ADB, SSH or a device. The panel is in English or Turkish (**TR | EN** in Global settings), and the small **i** next to each section explains it.

## Install

```
orca plugin install paranoidm42/orca-godot-unity-manager
```

The plugin is a `trusted-worker`: it runs its own Node.js code with your user account's access to the machine, so Orca asks you to approve it. Read the code first.

## Requirements

- Orca 1.4.247 or newer.
- Godot 4 for Godot projects. Web and Android builds need the matching export templates and an export preset; the Project tab shows what is missing.
- For Unity projects: an installed Unity Editor (tried with Unity 6), a licence and the Unity CLI (`winget install Unity.CLI` on Windows).
- Android (optional): Android platform-tools (`adb`), the Android SDK and JDK that Godot's Android export needs, and optionally `scrcpy`.
- Device servers (optional): a **Linux** server reachable with OpenSSH **key** login (no password prompts, host already in `known_hosts`), with `bash` and `adb` on `PATH` or in `~/Android/Sdk/platform-tools`.

**Platforms:** developed and used on Windows. macOS and Linux paths exist in the code but have not been tried; reports are welcome. On Linux, "copy output" needs `wl-copy` or `xclip`.

## Server projects (optional)

Keep the project on a server (where your agents and git live) and still open, play and build it on this computer. **Remote project** on the start screen mirrors a server folder into a local folder (default `~/GodotMirrors/<name>`). By default the copy is **one-way**: server changes arrive, local changes are overwritten and never reach the server. Choose **two-way** when adding if you also edit here. Local projects work as before; nothing changes unless you add a mirror.

1. Install [Mutagen](https://github.com/mutagen-io/mutagen/releases) on **this** computer only, or press **Install** next to Mutagen on the Prereqs card. On Windows, Install adds `%LOCALAPPDATA%\Programs\mutagen` to your user `PATH` first and aborts before downloading if that fails.
2. Enter `user@server` (and a port or key file if the server needs one; the plugin saves them as a `gb-…` entry in `~/.ssh/config`) and press **Connect**. Then browse the server's folders (Godot projects are marked), choose the local folder with the folder dialog, and press **Mirror**. The project opens when the mirror is ready.
3. Use the tabs as usual. The project card shows the sync state; its **…** menu holds **Pause**, **Excludes**, **Reset history** and **Remove**. Switching the branch of a server project changes the server's folder, so the card asks first. **Pause** and **Remove** never delete local files. A mirror whose sync history is damaged is paused within a minute; press **Reset history** to repair it.

- `.git`, `.godot/`, `build/`, `android/build/` and `.game-ops-backups/` are not synced: git stays on the server and each side imports for itself. Signing credentials live in `.godot/`, so set them once in the mirror before a release build.
- **Exclude** more files with comma-separated patterns (`*.psd, assets/raw/, .claude/worktrees/`) when adding, or later with the ⊘ button on the mirror. Files already copied are not deleted; excluding files the game loads breaks it.
- **Windows as the server:** set PowerShell as its SSH default shell (with `cmd.exe` Mutagen cannot connect on non-English Windows): as administrator, `New-ItemProperty -Path HKLM:\SOFTWARE\OpenSSH -Name DefaultShell -Value "C:\Program Files\PowerShell\7\pwsh.exe" -Force`. The plugin copies the Mutagen agent there itself.
- In two-way mode, a file changed on both sides is reported as a conflict and neither copy is overwritten.
- Do not put a mirror inside OneDrive, Dropbox or a similar synced folder.

## Settings

- **Global settings** (sliders button) belong to this computer: language, adb and scrcpy paths, the list of Godot versions, Unity editors and modules, and the agent skill on this computer and on your servers. Tools are found in `PATH`, the Android SDK and the usual install folders; a path you type always wins. Add Godot versions with **Add version...** (one file) or **Add folder...** (every Godot inside) and choose the default.
- **Project** tab belongs to the open project: Godot version, Android package, Android and Web export presets, Web output folder and an optional custom Web build command. Values come from `project.godot` and `export_presets.cfg`; leave a field empty to use them. An export preset is an entry you made in Godot under *Project > Export*. A value you type is saved to `.godot-builder.json` in the project, or on this computer when the project is a one-way mirror.

## Godot

The panel starts with a project screen: pick a recent project, **Local project** (folder dialog) or **Remote project** (see above). Godot and Unity projects are recognised by their files. The arrow next to the project name switches projects; the selects beside it pick the branch and worktree (`git switch` without force; a server worktree is mirrored). OpenGL or Vulkan is chosen before Play; only processes this plugin started are stopped.

**Clean start / Snapshots** work on the real `user://` folder (`%APPDATA%\Godot\app_userdata\<name>`, `~/Library/Application Support/Godot/app_userdata/<name>`, `~/.local/share/godot/app_userdata/<name>`, or the custom user dir from `project.godot`). Clean start lists the actual files (size, modified time) so you tick what to delete; the files are snapshotted first and put back if the game fails to launch. Named snapshots (for example "Before Boss") live in `<project>/.game-ops-backups/snapshots`. *Restore* overwrites only the files in the snapshot; *Full Restore* also removes files created after it. A safety snapshot is taken before every restore or Clean start. `logs/`, `shader_cache/`, `vulkan/` and `.godot/` are never listed, copied or deleted; restore and Clean start are blocked while a Godot process for the project runs; every path is checked to stay inside `user://` (no traversal, no symlink escapes). Tests redirect the user data folder with `GAME_OPS_APPDATA_OVERRIDE`.

**Tests** - gdUnit4 (`addons/gdUnit4`) and GUT (`addons/gut`) are detected; the suite list is built from the real `tests/` (or `test/`) folders. Without a runner the card says "No test runner detected". Output is summarized as passed, errors, failures and orphans. Console output is rate-limited, and `PERF fps=...` lines feed a bounded FPS series with a chart and per-run history. Godot opens in its own window; Orca panels cannot embed it.

## Unity

**Play** builds a hidden copy of the project under `~/.godot-builder/unity-play` with a background Unity and opens the game itself, without the Unity window. The first run takes minutes; later runs take seconds. **Editor** opens the real Unity. The tools below it check the code, import and export `.unitypackage` files, clean caches and show project health. Android and Web builds run through the Unity CLI. Keystore passwords are passed through the environment, not on the command line.

## Web

Build Web runs `godot --headless --import`, then `godot --headless --export-release "<Web preset>" <output>/index.html`. The output folder is one setting (default `build/web`). With a **Custom Web build command** (for example `bash tools/web_build.sh`) that command runs instead, in the project folder, with `GODOT`, `WEB_OUTPUT_DIR` and `WEB_PRESET` set; on Windows a leading `bash`/`sh` is run with Git Bash directly. Builds run in the background with a progress timer. Serve locally starts a static server on `127.0.0.1` only (port 8060 or the next free one) with the wasm MIME type and COOP/COEP headers, no directory listing and path-traversal protection.

## Android

Default workflow is local USB/ADB. Build APK/AAB through the project's Android preset (saved under `build/` or the output folder you choose, named like `Game-v0.9.5-b14.aab`), install only the APK, launch/stop/uninstall the package, scrcpy, screenshot, keep-awake and Godot/GLES3 logcat. No SSH credentials are read or stored.

**File drop box**: drag files onto the box in *Device tools* to copy them to the phone's `Download` folder. APKs are copied too, never installed. Large files go through Orca's message limit slowly, so the worker first looks for the same file (name, size, modified time) in the project, `~/Downloads` and your home folder and, after comparing its first bytes, pushes it straight from disk. Screenshots are saved to `~/Downloads`.

The **Devices** button in the top bar opens one screen for every phone, shared by all projects; it also works before a project is open.

**Phones** lists every saved, connected and nearby phone once. For an unpaired Android 11+ phone press **Pair**, open *Wireless debugging > Pair device with pairing code* on it and type the 6-digit code; the ports are found and the phone connects by itself.

**Add a phone**: **USB → Wi-Fi** switches the selected USB phone to network adb (`adb tcpip 5555`) and connects to it; the port stays open on the phone's Wi-Fi until it restarts. A phone that is not in the list can be paired with the pairing `IP:port` and code, or connected by address if it is already paired.

**Device servers**: add any number of `user@host` machines on the Devices screen, then scan the devices attached to their `adb`, and connect one so it appears in the local `adb` as `127.0.0.1:16000` and up. A USB phone is switched to network adb (`adb tcpip`) while connected, which also opens that port on the phone's Wi-Fi; **Disconnect** switches it back to USB.

## Develop and validate

```
npm install
orca plugin types .
npm run typecheck
npm test
orca plugin validate .
orca plugin dev load .
orca plugin dev reload .
```

Pure modules (`projectParser`, `exportPresetParser`, `toolDetector`, `configResolver`, `saveSnapshotManager`, `exportRunner`, `testRunner`, `deviceWireless`, `deviceProvider`) take narrow ports from `src/ports.ts` and have no direct `fs`/`os`/`child_process` access.

The visible plugin and panel title are **Godot/Unity Manager**; the stable plugin/panel id remains `remote-ops`.

## File scan before Play (Godot)

Godot must import new or changed assets before the game runs. Play now does this only when something that matters changed since the last scan: a file was added, removed or renamed, an imported asset changed, or a script's `class_name`/`extends` line changed. Edits inside a script or scene do not need it. **Auto scan changed files** runs the same scan in the background once files have been unchanged for about a minute, while no Godot is running for the project. Opening a project with Godot runs the editor plugins inside it, so a new project is asked about once (**Trust** or **Not now**) before this scan touches it; pressing Play, a test or a build also counts as trust. **Project check > Scan files now** scans at once.

## Agent skill

`skills/godot-mobile-test/SKILL.md` teaches Claude Code and other agents to build, check and phone-test Godot and Unity projects through this plugin. Copy it to `~/.claude/skills/godot-mobile-test/SKILL.md` (or your agent's skills folder). If the plugin is installed from git, use the key `paranoidm42.remote-ops` in its commands instead of `local.remote-ops`.

## License

MIT, see [LICENSE](LICENSE).
