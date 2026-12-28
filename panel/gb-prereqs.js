(function () {
  'use strict';
  var containers = []; // [{el, group}]
  var items = [], platform = '', busy = false, busyId = '', message = '', loaded = false;
  var skill = null;
  var serverTargets = [], chosenServer = '', serverSkillStatus = null, serverSkillFor = '';

  // Tools with a saved path setting in Global settings: setting key + pickFile kind.
  var PATH_TOOLS = {
    adb: { key: 'adbPath', kind: 'adb' },
    scrcpy: { key: 'scrcpyPath', kind: 'scrcpy' }
  };

  function isWindows() { return platform === 'win32' || platform === 'windows' || platform === 'win'; }
  function hasMissing() {
    for (var i = 0; i < items.length; i++) { if (!items[i].installed) return true; }
    return false;
  }
  function canInstallAny() {
    for (var i = 0; i < items.length; i++) {
      if (!items[i].installed && items[i].canInstall) return true;
    }
    return false;
  }

  function rowHtml(it, dis) {
    var sub = it.detail || it.hint || '';
    var h = '<div class="gb-row gb-wrap gb-tool-row"><div class="gb-grow"><div>' + GB.esc(it.label) + '</div>';
    var pathTool = PATH_TOOLS[it.id];
    if (pathTool) {
      var form = GB.state && GB.state.form ? GB.state.form : {};
      var val = form[pathTool.key] == null ? '' : String(form[pathTool.key]);
      h += '<div class="gb-row"><input class="gb-input gb-mono gb-grow" data-key="' + GB.esc(pathTool.key) + '" data-tool="' + GB.esc(it.id) + '" value="' + GB.esc(val) + '" spellcheck="false" autocomplete="off" placeholder="' + GB.esc(sub) + '">'
        + '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="browse" data-key="' + GB.esc(pathTool.key) + '" data-kind="' + GB.esc(pathTool.kind) + '">Browse\u2026</button></div>';
    } else if (sub) {
      h += '<div class="gb-small gb-muted gb-trunc" title="' + GB.esc(sub) + '">' + GB.esc(sub) + '</div>';
    }
    h += '</div>';
    if (it.installed) {
      h += '<span class="gb-badge gb-badge-ok">OK</span>';
    } else if (it.canInstall) {
      h += '<button class="gb-btn gb-btn-sm gb-btn-success" data-action="install" data-id="' + GB.esc(it.id) + '"' + dis + '>' + GB.icon('download') + ' Install</button>';
    } else {
      h += '<span class="gb-badge gb-badge-warn">Missing</span>';
    }
    h += '</div>';
    return h;
  }

  function renderInto(entry) {
    var dis = busy ? ' disabled' : '';
    var h = '';
    var groups = GBLogic.globalToolGroups(items);
    var own = groups[entry.group] || [];
    for (var i = 0; i < own.length; i++) h += rowHtml(own[i], dis);
    if (entry.group === 'general') {
      h += '<div class="gb-row gb-wrap">';
      h += '<button class="gb-btn gb-btn-sm gb-btn-ghost" data-action="recheck"' + dis + '>' + GB.icon('refresh') + ' Recheck</button>';
      if (hasMissing() && canInstallAny()) {
        h += '<button class="gb-btn gb-btn-sm gb-btn-primary" data-action="install-all"' + dis + '>' + GB.icon('download') + ' Install all missing</button>';
      }
      h += '</div>';
    }
    if (entry.group === 'general' && skill && skill.available) {
      var allOk = skill.targets.length > 0, any = false;
      for (var s = 0; s < skill.targets.length; s++) { if (!skill.targets[s].upToDate) allOk = false; if (skill.targets[s].installed) any = true; }
      h += '<div class="gb-row gb-wrap"><div class="gb-grow"><div>Agent skill (godot-mobile-test)</div><div class="gb-small gb-muted">Lets AI agents build and phone-test Godot and Unity projects through this plugin.</div></div>';
      h += allOk ? '<span class="gb-badge gb-badge-ok">Installed</span>' : '<button class="gb-btn gb-btn-sm gb-btn-success" data-action="skill-install"' + dis + '>' + GB.icon('download') + (any ? ' Update skill' : ' Install skill') + '</button>';
      h += '</div>';
      h += '<div class="gb-row gb-wrap"><div class="gb-grow"><div>Agent skill on a server</div><div class="gb-small gb-muted">Installs the server-side phone-test skill where your agent works on the game (adb runs there).</div></div></div>';
      h += '<div class="gb-row gb-wrap">';
      h += '<select class="gb-input gb-mono gb-grow" data-role="skill-server" aria-label="Server"' + dis + '>';
      if (serverTargets.length === 0) {
        h += '<option value="" disabled selected>No servers known</option>';
      } else {
        for (var t = 0; t < serverTargets.length; t++) {
          var tgt = serverTargets[t];
          h += '<option value="' + GB.esc(tgt) + '"' + (tgt === chosenServer ? ' selected' : '') + '>' + GB.esc(tgt) + '</option>';
        }
      }
      h += '</select>';
      var sst = serverSkillStatus && serverSkillFor === chosenServer ? serverSkillStatus.status : '';
      var ssFailed = serverSkillStatus && serverSkillFor === chosenServer && serverSkillStatus.ok === false;
      if (sst === 'current') {
        h += '<span class="gb-badge gb-badge-ok">Up to date</span>';
      } else {
        h += '<button class="gb-btn gb-btn-sm gb-btn-success" data-action="skill-server"' + (busy || serverTargets.length === 0 ? ' disabled' : '') + '>' + GB.icon('download') + (sst === 'outdated' ? ' Update' : ' Install') + '</button>';
      }
      h += '</div>';
      if (ssFailed) h += '<div class="gb-small gb-muted" data-role="skill-server-status">' + GB.esc(serverSkillStatus.message || 'Not installed') + '</div>';
      else if (sst === 'outdated') h += '<div class="gb-small gb-muted" data-role="skill-server-status">Update available</div>';
      else if (sst === 'missing') h += '<div class="gb-small gb-muted" data-role="skill-server-status">Not installed</div>';
    }
    if (entry.group === 'general') h += '<div class="gb-hint">' + GB.esc(message) + '</div>';
    GB.setHtml(entry.el, h);
  }

  function render() {
    for (var i = 0; i < containers.length; i++) renderInto(containers[i]);
  }

  function loadServerSkillStatus() {
    var target = chosenServer;
    if (!target) return;
    GB.rpc('skill.serverStatus', { target: target }, 15000).then(function (ss) {
      if (chosenServer !== target) return;
      serverSkillStatus = ss || null;
      serverSkillFor = target;
      render();
    }, function () { render(); });
  }

  async function refresh() {
    try {
      var res = await GB.rpc('prereq.status', undefined, 60000);
      platform = (res && res.platform) || '';
      items = (res && res.items) || [];
      skill = await GB.rpc('skill.status', undefined, 10000);
      var list = [];
      try {
        var hr = await GB.rpc('hosts.list', undefined, 10000);
        var hosts = (hr && hr.hosts) || [];
        for (var a = 0; a < hosts.length; a++) { if (typeof hosts[a] === 'string' && hosts[a]) list.push(hosts[a]); }
      } catch (_) {}
      try {
        var mr = await GB.rpc('mirror.list', undefined, 10000);
        var mirrors = (mr && mr.mirrors) || [];
        for (var b = 0; b < mirrors.length; b++) {
          var mt = mirrors[b] && mirrors[b].target;
          if (typeof mt === 'string' && mt) list.push(mt);
        }
      } catch (_) {}
      var uniq = [];
      for (var c = 0; c < list.length; c++) { if (uniq.indexOf(list[c]) === -1) uniq.push(list[c]); }
      serverTargets = uniq;
      if (uniq.indexOf(chosenServer) === -1) chosenServer = uniq.length ? uniq[0] : '';
      serverSkillStatus = null;
      serverSkillFor = '';
      if (chosenServer) loadServerSkillStatus();
    } catch (e) {
      message = GB.errorText(e);
    }
    GB.set({ prereqsTick: Date.now() });
  }

  async function doInstall(it) {
    try {
      var res = await GB.rpc('prereq.install', { id: it.id }, 900000);
      message = (res && res.message) || '';
      try {
        await GB.rpc('tools.detect', { rescan: true }, 30000);
      } catch (_) {}
      await refresh();
      return (res && res.ok) ? null : (message || 'Install failed');
    } catch (e) {
      message = GB.errorText(e);
      return message;
    }
  }

  async function runInstall(id) {
    if (busy) return;
    var it = null;
    for (var i = 0; i < items.length; i++) { if (items[i].id === id) { it = items[i]; break; } }
    if (!it) return;
    busy = true;
    busyId = id;
    message = 'Installing ' + it.label + '… (can take a minute)';
    render();
    try {
      await doInstall(it);
    } finally {
      busy = false;
      busyId = '';
      render();
    }
  }

  async function runInstallAll() {
    if (busy) return;
    busy = true;
    busyId = '';
    render();
    var targets = [];
    for (var i = 0; i < items.length; i++) {
      if (!items[i].installed && items[i].canInstall) targets.push(items[i]);
    }
    var installed = 0;
    var failure = null;
    for (var k = 0; k < targets.length; k++) {
      var it = targets[k];
      busyId = it.id;
      message = 'Installing ' + it.label + '… (can take a minute)';
      render();
      var err = await doInstall(it);
      if (err) { failure = err; break; }
      installed++;
    }
    busy = false;
    busyId = '';
    if (failure) {
      message = failure;
    } else {
      message = 'Installed ' + installed + ' tool(s).';
    }
    render();
  }

  async function runRecheck() {
    if (busy) return;
    busy = true;
    busyId = '';
    message = 'Checking…';
    render();
    try {
      await refresh();
      message = '';
    } catch (e) {
      message = GB.errorText(e);
    } finally {
      busy = false;
      busyId = '';
      render();
    }
  }

  function onClick(e) {
    var btn = e.target && e.target.closest ? e.target.closest('button[data-action]') : null;
    if (!btn || busy) return;
    var action = btn.getAttribute('data-action');
    if (action === 'recheck') {
      runRecheck();
    } else if (action === 'install') {
      runInstall(btn.getAttribute('data-id'));
    } else if (action === 'skill-install') {
      busy = true; render();
      GB.rpc('skill.install', {}, 15000).then(function (r) { message = (r && r.message) || ''; return refresh(); }, function (e) { message = GB.errorText(e); }).then(function () { busy = false; render(); });
    } else if (action === 'skill-server') {
      if (busy || !chosenServer) return;
      busy = true;
      message = 'Installing on ' + chosenServer + '…';
      render();
      GB.rpc('skill.installServer', { target: chosenServer }, 60000).then(function (r) {
        message = (r && r.message) || '';
      }, function (e) {
        message = GB.errorText(e);
      }).then(function () {
        return refresh();
      }).then(function () {
        busy = false;
        render();
      });
    } else if (action === 'install-all') {
      runInstallAll();
    }
  }

  function mount(el, opts) {
    if (!el) return;
    var group = (opts && opts.group) || 'general';
    var existing = null;
    for (var i = 0; i < containers.length; i++) if (containers[i].el === el) existing = containers[i];
    if (existing) existing.group = group;
    else containers.push({ el: el, group: group });
    if (!el.__gbPrereq) {
      el.addEventListener('click', onClick);
      el.__gbPrereq = true;
    }
    if (!el.__gbPrereqChange) {
      el.addEventListener('change', function (e) {
        var sel = e.target && e.target.closest ? e.target.closest('select[data-role="skill-server"]') : null;
        if (!sel) return;
        chosenServer = sel.value;
        serverSkillStatus = null; serverSkillFor = '';
        render();
        loadServerSkillStatus();
      });
      el.__gbPrereqChange = true;
    }
    render();
    if (!loaded) {
      loaded = true;
      (async function () {
        await refresh();
        render();
        GB.set({ prereqsTick: Date.now() });
      })();
    }
  }

  GB.prereqsCard = {
    mount: mount,
    getItems: function () { return items; },
    refresh: function () { return refresh().then(function () { render(); GB.set({ prereqsTick: Date.now() }); }); }
  };
})();
