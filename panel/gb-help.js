(function () {
  'use strict';

  // One data table for the whole guide. Each line is one short plain sentence.
  const SECTIONS = [
    { id: 'start', title: 'First steps', lines: [
      'Open a project first. Click a project in the list, or add one with Local project or Remote project.',
      'Open Global settings once and check that every tool shows OK. Install anything that is missing.',
      'Open Devices and connect your phone, or add a server and connect a phone through it.',
      'Open the Project tab and fix anything listed under This project needs.',
      'Press Play on the Play tab to run the game.',
      'Press ? in the header any time to come back here. Press Back or Escape to leave.',
    ] },
    { id: 'home', title: 'Choose a project', lines: [
      'Click a recent project to open it.',
      'The ... button opens project actions. There you can rename the project, retarget a server project, sync it, remove it from the list, or move its folder to trash after you type its name.',
      'Local project picks a folder on this computer. Remote project works on a server folder.',
      'If a folder is found but its engine is not known, the Godot or Unity buttons tell the panel which engine it is. Cancel closes that question.',
      'Back to your project returns to the project you came from.',
    ] },
    { id: 'play-godot', title: 'Play (Godot)', lines: [
      'OpenGL and Vulkan pick the graphics mode. Picking a mode does not start the game.',
      'Play starts the game in the picked mode.',
      'The round-arrow button restarts the running game.',
      'The square button stops the running game.',
      'Editor opens the Godot editor for this project.',
      'Scene picks which scene Play starts. Main scene runs the project main scene. A list with many scenes gets a search box.',
      'Auto scan changed files scans changed files in the background about a minute after you stop editing.',
      'The status line under the buttons says what Play is doing now.',
    ] },
    { id: 'tests', title: 'Tests', lines: [
      'Tests runs the picked gdUnit4 or GUT test suite with Run Suite.',
    ] },
    { id: 'clean-start', title: 'Clean start', lines: [
      'Clean start ticks the user data files you want gone. Select all ticks every file. Clear unticks every file.',
      'Back up and delete the ticked files must be on before Fresh Run works. Everything picked is backed up first.',
      'Fresh Run deletes the ticked files and starts the game. Fresh Run + Logcat does the same and also starts logcat.',
    ] },
    { id: 'snapshots', title: 'Snapshots', lines: [
      'Snapshots saves the user data folder under the name you type.',
      'Restore puts a snapshot back. Full Restore also removes save files made after that snapshot. Delete removes a snapshot.',
    ] },
    { id: 'project-check', title: 'Project check', lines: [
      'Project check shows the Scan files now (import) button. It scans the project files now.',
    ] },
    { id: 'play-unity', title: 'Play (Unity)', lines: [
      'Portrait and Landscape pick how the game window is shown. Picking does not start the game.',
      'Play prepares and starts the game in its own window. Unity stays out of sight.',
      'The first run takes several minutes. Later runs take seconds.',
      'The round-arrow button restarts the running game.',
      'The square button stops the running game.',
      'Editor opens the Unity Editor window.',
      'Scene picks which scene Play starts. Main scene runs the first enabled scene in the build settings. A list with many scenes gets a search box.',
      'Keep the game ready in the background keeps a copy ready so later Play presses are fast.',
      'Errors from the run are listed as file and line inside the card.',
    ] },
    { id: 'unity-tests', title: 'Unity Tests', lines: [
      'Check code asks the background Editor to compile the project and lists the errors.',
      'Console shows the Editor console lines.',
      'Start in background starts the Editor without a window. Stop stops it.',
      'If the pipeline package is missing, Allow installs it into the project. Cancel closes the question.',
    ] },
    { id: 'unity-packages', title: 'Packages', lines: [
      'Packages imports or exports a .unitypackage file. Choose picks the file. Inspect shows what is inside. Import asks you to confirm before it overwrites anything.',
    ] },
    { id: 'unity-cleanup', title: 'Clean up', lines: [
      'Clean up previews cache folders from the project and deletes the ones you pick.',
    ] },
    { id: 'unity-project-check', title: 'Project check', lines: [
      'Project check shows Health and Size for the Unity project.',
    ] },
    { id: 'android', title: 'Android device', lines: [
      'The device list picks the phone used by the Android tab.',
      'Refresh Devices looks for phones again.',
      'Manage devices opens the Devices page.',
      'The dot and the badge show whether a phone is connected.',
    ] },
    { id: 'device-tools', title: 'Device tools', lines: [
      'scrcpy shows and controls the phone screen.',
      'Screenshot saves a picture of the phone screen.',
      'Keep Awake stops the phone screen from sleeping. Press it again to turn that off.',
      'Godot / GLES3 logcat starts or stops the log stream. Its label says which state it is in.',
      'You can drop files onto the drop area to send them to the phone.',
    ] },
    { id: 'android-build', title: 'Build & Deploy (build)', lines: [
      'Build APK builds an installable APK with the Godot Android export preset.',
      'Build AAB builds an app bundle for Google Play. An AAB cannot be installed on a phone.',
      'In Unity this card shows Build APK, Build AAB, or Build Web, plus version and output fields.',
      'Choose picks the output folder. The file name holds the version name and version code.',
      'Cancel stops a running build.',
    ] },
    { id: 'deploy', title: 'Deploy', lines: [
      'Install APK installs the built APK on the picked phone.',
      'Launch starts the app on the phone.',
      'Force Stop stops the app on the phone.',
      'Uninstall removes the app from the phone.',
    ] },
    { id: 'web', title: 'Web', lines: [
      'Build Web builds the web export.',
      'Serve locally serves the last web build on this computer.',
      'Stop server stops that local server.',
      'Copy URL copies the local address. Open in browser opens it.',
      'Cancel stops a running web build.',
      'In Unity this card builds Web and can stop the background Editor first with Stop Editor + Web.',
    ] },
    { id: 'project', title: 'Project', lines: [
      'These fields belong to this project only.',
      'Godot version picks the Godot executable for this project. Global default uses Global settings.',
      'Android package, Android preset, Web preset, Web output folder and the custom Web build command are saved into this project.',
      'Save Project Settings saves the fields.',
      'Unity projects show the same rows read only. Change them in Unity under Player Settings.',
      'Global settings opens the tools for this computer.',
    ] },
    { id: 'project-needs', title: 'This project needs', lines: [
      'This card lists what this project still needs, such as the engine, Android support, Web support, or export templates.',
      'Ready means the item is there. Missing means it is not.',
      'Install downloads and installs the missing item.',
      'In Global settings the same card shows Export templates or Editors, licence and modules for this computer.',
    ] },
    { id: 'phones', title: 'Phones', lines: [
      'Each row is one phone. It shows the name, how it is connected, and its state.',
      'Use picks the phone. A tick shows the phone in use.',
      'Connect connects the phone. The ⋯ menu holds Forget, the serial number and the address.',
      'Pair on an unpaired phone opens pairing steps under its row. Open Wireless debugging with pairing code on the phone, then type the 6-digit code.',
      'Refresh looks for phones again.',
      '+ Add phone opens the add form.',
    ] },
    { id: 'add-phone', title: 'Add a phone', lines: [
      'USB → Wi-Fi switches the selected USB phone to Wi-Fi.',
      'Phone not in the list? is for a phone missing from the list. Pair first with the pairing IP:port and the 6-digit code.',
      'Pairing uses only the pairing IP:port and code. The connection (connect) port is different: after pairing it is found automatically within 10 seconds and the phone connects.',
      'Only if that fails, or for an already paired phone under "Already paired? Connect by address", Connect uses the IP:port from Wireless debugging.',
      'Cancel closes the form without changes.',
    ] },
    { id: 'servers', title: 'Servers', lines: [
      'Each server shows its own phones.',
      'Connect connects one phone of that server. Disconnect and Reconnect are in its ⋯ menu.',
      'The ⋯ menu beside the server name holds Scan, which looks for its phones again, and Remove.',
      'Remove deletes the server from the list.',
      '+ Add server opens the add form. Cancel closes it.',
    ] },
    { id: 'remote-form', title: 'Remote project form', lines: [
      'Open a saved server, remove a saved server, or add a new one.',
      'Browse server folders opens the folder list. Open a folder to go in. Use this folder picks it.',
      'Choose a folder on this computer picks the local folder.',
      'Add saves the server and connects. Cancel closes the form.',
    ] },
    { id: 'global-settings', title: 'Global settings', lines: [
      'These settings are for this computer only.',
      'Back returns to the project you came from.',
      'Auto-Detect looks for the tools again.',
      'Save Settings keeps the paths you typed or picked.',
      'The badge at the top says All ready, or how many tools are missing.',
    ] },
    { id: 'general', title: 'General (tools)', lines: [
      'General lists git, ssh, mutagen, adb, scrcpy, the default project folder, and the agent skill.',
      'Browse picks a tool file or a folder.',
      'Install installs a missing tool. Install all missing installs every missing tool that can be installed.',
      'Recheck looks for the tools again.',
      'Install skill or Update skill installs the agent skill on this computer.',
      'Agent skill on a server shows Up to date, Update available or Not installed for the chosen server. Pick the server first; Install or Update runs on it.',
    ] },
    { id: 'godot-tools', title: 'Godot (tools)', lines: [
      'Godot lists the Godot executable, export templates, JDK, and Android SDK.',
      'Browse picks a tool file or folder.',
      'Godot versions lists every Godot version with its path. Make default chooses the default; the default version cannot be removed.',
      'Add version... picks one Godot executable file. Add folder... finds all Godots inside a folder.',
      'Install installs a missing tool. Export templates installs the templates for the Godot version in use.',
    ] },
    { id: 'unity-tools', title: 'Unity (tools)', lines: [
      'Unity lists the Unity CLI, the licence, the editors, and the modules.',
      'Install installs a missing editor or module. The plan shows the download size first.',
      'Open Global settings jumps here from a project.',
    ] },
    { id: 'console', title: 'Live logs', lines: [
      'Live logs shows the output of running games and tools.',
      'The search box filters the lines. The stream list picks stdout, stderr, or system lines.',
      'Clear empties the view. Copy copies the visible lines.',
      'The FPS trend card shows frames per second while a game runs.',
    ] },
    { id: 'running', title: 'Running', lines: [
      'Running lists processes that are still going.',
      'Stop stops that process.',
    ] },
  ];

  function sectionById(id) {
    for (let i = 0; i < SECTIONS.length; i++) if (SECTIONS[i].id === id) return SECTIONS[i];
    return null;
  }

  function guideHtml(wanted) {
    const openId = wanted && sectionById(wanted) ? wanted : 'start';
    return SECTIONS.map(function (s) {
      const open = s.id === openId ? ' open' : '';
      return '<details class="gb-card gb-help-section" id="gb-help-' + GB.esc(s.id) + '" data-role="help-section" data-section="' + GB.esc(s.id) + '"' + open + '>' +
        '<summary class="gb-card-title">' + GB.esc(s.title) + '</summary>' +
        s.lines.map(function (line) { return '<p class="gb-help-line">' + GB.esc(line) + '</p>'; }).join('') +
        '</details>';
    }).join('');
  }

  function goHelpBack() {
    if (GB.shell && typeof GB.shell.goHelpBack === 'function') GB.shell.goHelpBack();
    else if (GB.shell && typeof GB.shell.goBack === 'function') GB.shell.goBack();
  }

  let viewRoot = null;
  let lastFocusSeq = null;

  function renderGuide(wanted) {
    GB.setHtml(viewRoot,
      '<div class="gb-stack">' +
      '<div class="gb-row"><button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="help-back">Back</button></div>' +
      guideHtml(wanted) +
      '</div>');
    viewRoot._gbHtml = viewRoot.innerHTML;
  }

  function mount(root) {
    viewRoot = root || viewRoot;
    if (!viewRoot) return;
    renderGuide((GB.state && GB.state.helpSection) || 'start');
    viewRoot.addEventListener('click', function (event) {
      const t = event.target && typeof event.target.closest === 'function' ? event.target.closest('[data-action="help-back"]') : null;
      if (!t || viewRoot.contains && !viewRoot.contains(t)) return;
      goHelpBack();
    });
  }

  function update(state) {
    if (!viewRoot) return;
    const st = state || GB.state || {};
    if (!viewRoot._gbHtml) mount(viewRoot);
    if (st.view !== 'help') return;
    const seq = st.helpFocusSeq || 0;
    if (seq === lastFocusSeq) return;
    lastFocusSeq = seq;
    const wanted = st.helpSection || 'start';
    renderGuide(wanted);
    const el = typeof viewRoot.querySelector === 'function'
      ? viewRoot.querySelector('[data-section="' + wanted + '"]') : null;
    if (el && typeof el.scrollIntoView === 'function') { try { el.scrollIntoView(); } catch (e) {} }
  }

  function onDocumentKey(event) {
    if (!event || event.key !== 'Escape') return;
    if (!GB.state || GB.state.view !== 'help') return;
    goHelpBack();
  }
  function attachDismissKeys() {
    if (typeof document === 'undefined' || !document || typeof document.addEventListener !== 'function') return;
    document.addEventListener('keydown', onDocumentKey);
  }

  GB.helpData = { sections: SECTIONS, sectionById: sectionById };
  attachDismissKeys();
  GB.registerView('help', { mount: mount, update: update });
})();
