(function () {
  'use strict';
  var containerEl = null;
  var selectsEl = null;
  var alertsEl = null;
  var lastHtml = '', lastSelectsHtml = '', lastAlertsHtml = '';
  var state = { resolution: null, busy: false, session: true };
  var picking = false, message = '', shownPath = '', pendingBranch = '';
  var mirrors = [];
  var hostNames = {}, hostNamesFor = '';

  function serverDisplay(resolution) {
    if (!resolution) return '';
    var target = resolution.serverTarget || resolution.remote || '';
    if (!target) return '';
    var n = hostNames[target];
    if (n && n.indexOf('gb-') !== 0) return n;
    if (target.indexOf('gb-') !== 0) return target;
    return '';
  }

  function ensureHostNames(resolution) {
    var target = resolution && (resolution.serverTarget || resolution.remote);
    if (!target || hostNamesFor === target) return;
    hostNamesFor = target;
    GB.rpc('hosts.list', {}).then(function (res) {
      hostNames = (res && res.names) || {};
      lastHtml = '';
      render();
    }).catch(function () {});
  }




  function findActive(resolution) {
    if (!resolution) return null;
    var projects = resolution.projects || [];
    var activePath = resolution.activePath || '';
    for (var i = 0; i < projects.length; i++) {
      var p = projects[i];
      if (p && p.active) return p;
    }
    if (activePath) {
      for (var j = 0; j < projects.length; j++) {
        if (projects[j] && projects[j].path === activePath) return projects[j];
      }
    }
    return null;
  }

  function focusedIn(el) {
    var ae = document.activeElement;
    return !!(el && ae && ae.tagName && /^(INPUT|SELECT|TEXTAREA)$/.test(ae.tagName) && el.contains(ae));
  }

  function render() {
    var resolution = (state.resolution || null) && state.session !== false ? state.resolution : null;
    var busy = !!state.busy || picking;
    var dis = busy ? ' disabled' : '';
    var active = findActive(resolution);
    var activePath = '';
    if (resolution) activePath = resolution.activePath || (active && active.path) || '';
    if (!activePath && active) activePath = active.path || '';
    var foot = '';
    foot += '<div class="gb-row gb-wrap">';
    foot += '<strong class="gb-trunc gb-grow" data-no-i18n title="' + GB.esc(activePath || '') + '">' + GB.esc(activePath ? GB.folderName(activePath) : 'No project') + '</strong>';
    if (GB.mirrorMenu && GB.mirrorMenu.html) foot += GB.mirrorMenu.html(activePath);
    foot += '<button class="gb-btn gb-btn-ghost gb-btn-sm gb-btn-icon" data-action="target-refresh" aria-label="Refresh" title="Refresh"' + dis + '>' + GB.icon('refresh') + '</button>';
    foot += '</div>';
    if (GB.mirrorMenu && GB.mirrorMenu.detailsHtml) foot += GB.mirrorMenu.detailsHtml(activePath);
    if (activePath) {
      foot += '<div class="gb-small gb-muted gb-mono gb-trunc" title="' + GB.esc(activePath) + '">' + GB.esc(activePath) + '</div>';
    } else {
      foot += '<div class="gb-small gb-muted">No folder chosen.</div>';
    }
    if (active && !active.hasProjectFile) {
      foot += '<div class="gb-hint">This folder has no project.godot.</div>';
    }
    var bits = [];
    if (resolution && resolution.branch && !((resolution.branches || []).length)) bits.push('<span data-no-i18n>' + GB.esc(resolution.branch) + '</span>');
    var serverName = serverDisplay(resolution);
    if (serverName) bits.push('on <span data-no-i18n>' + GB.esc(serverName) + '</span>');
    if (resolution && resolution.readOnly) bits.push('read-only copy');
    if (resolution && resolution.dirty > 0) bits.push(GB.esc(resolution.dirty) + ' uncommitted');
    if (bits.length > 0) {
      foot += '<div class="gb-small gb-muted" title="Switching keeps uncommitted changes; git refuses if they would be overwritten.">' + bits.join(' · ') + '</div>';
    }
    var projects = (resolution && resolution.projects) || [];
    var worktrees = [];
    for (var i = 0; i < projects.length; i++) {
      var p = projects[i];
      if (!p) continue;
      if (p.source === 'worktree') worktrees.push(p);
    }
    var branches = (resolution && resolution.branches) || [];
    var serverWorktrees = (resolution && resolution.serverWorktrees) || [];
    var serverTarget = (resolution && resolution.serverTarget) || '';
    var showWorktree = !serverTarget && worktrees.length >= 1;
    var showServer = !!serverTarget && serverWorktrees.length > 0;
    var sel = '';
    if (branches.length > 0) {
      sel += '<select class="gb-select" data-role="target-branch" aria-label="Branch" title="Branch"' + (busy ? ' disabled' : '') + '>';
      for (var b = 0; b < branches.length; b++) {
        var br = branches[b];
        var bsel = (br === (pendingBranch || resolution.branch)) ? ' selected' : '';
        sel += '<option value="' + GB.esc(br) + '"' + bsel + ' data-no-i18n>' + GB.esc(br) + '</option>';
      }
      sel += '</select>';
    }
    if (showWorktree) {
      sel += '<select class="gb-select" data-role="target-worktree" aria-label="Git worktree" title="Git worktree"' + (busy ? ' disabled' : '') + '>';
      for (var w = 0; w < worktrees.length; w++) {
        var wp = worktrees[w];
        var wtext = GB.esc(GB.folderName(wp.path));
        var wsel = (wp.active || wp.path === activePath) ? ' selected' : '';
        sel += '<option value="' + GB.esc(wp.path) + '"' + wsel + ' data-no-i18n>' + wtext + '</option>';
      }
      sel += '</select>';
    }
    if (showServer) {
      sel += '<select class="gb-select" data-role="target-server-worktree" aria-label="Server worktree" title="Server worktree"' + (busy ? ' disabled' : '') + '>';
      for (var sw = 0; sw < serverWorktrees.length; sw++) {
        var swp = serverWorktrees[sw];
        var swtext = GB.esc(GB.folderName(swp.path));
        var swsel = swp.current ? ' selected' : '';
        sel += '<option value="' + GB.esc(swp.path) + '"' + swsel + ' data-no-i18n>' + swtext + '</option>';
      }
      sel += '</select>';
    }
    var alerts = '';
    if (pendingBranch) {
      alerts += '<div class="gb-hint">Switch the server folder to ' + GB.esc(pendingBranch) + '? Anyone working there is switched too, and uncommitted changes move along.</div>';
      alerts += '<div class="gb-row"><button class="gb-btn gb-btn-sm gb-btn-warning" data-action="target-switch-yes"' + dis + '>Switch</button>';
      alerts += '<button class="gb-btn gb-btn-sm gb-btn-ghost" data-action="target-switch-no"' + dis + '>Cancel</button></div>';
    }
    if (busy || message) {
      alerts += '<div class="gb-hint">' + (busy ? 'Working…' : GB.esc(message)) + '</div>';
    }
    if (GB.mirrorMenu && GB.mirrorMenu.html && GB.mirrorMenu.badgeText) {
      var m = GB.mirrorMenu.activeMirror ? GB.mirrorMenu.activeMirror(activePath) : null;
      if (m && GB.mirrorMenu.badgeText(m) !== 'In sync') {
        alerts += '<div class="gb-row gb-wrap">' + GB.mirrorMenu.html(activePath) + '</div>';
        if (GB.mirrorMenu.detailsHtml) alerts += GB.mirrorMenu.detailsHtml(activePath);
      }
    }
    if (containerEl && !focusedIn(containerEl) && foot !== lastHtml) { lastHtml = foot; GB.setHtml(containerEl, foot); }
    if (selectsEl && !focusedIn(selectsEl) && sel !== lastSelectsHtml) { lastSelectsHtml = sel; GB.setHtml(selectsEl, sel); if (GB.show) GB.show(selectsEl, !!sel); }
    if (alertsEl && !focusedIn(alertsEl) && alerts !== lastAlertsHtml) { lastAlertsHtml = alerts; GB.setHtml(alertsEl, alerts); }
  }

  function showMessage(msg) { message = msg || ''; render(); }

  function onClick(e) {
    var btn = e.target && e.target.closest ? e.target.closest('button[data-action]') : null;
    if (!btn) return;
    var action = btn.getAttribute('data-action');
    if ((state.busy || picking) && action !== 'target-refresh') return;

    if (action === 'target-switch-yes' || action === 'target-switch-no') {
      var chosen = pendingBranch;
      pendingBranch = '';
      if (action === 'target-switch-yes') switchBranch(chosen);
      else render();
      return;
    }
    if (action === 'target-refresh') {
      GB.actions.refreshProjects();
      return;
    }
  }

  function onChange(e) {
    var t = e.target;
    if (!t || !t.getAttribute) return;
    if (t.blur) t.blur(); // a focused select is never redrawn and would keep the old project's branches
    var role = t.getAttribute('data-role');
    if (role === 'target-worktree' || role === 'target-recent') {
      var value = t.value;
      if (value) GB.actions.selectProject(value);
      return;
    }
    if (role === 'target-branch') {
      if (state.resolution && state.resolution.serverTarget) { pendingBranch = t.value === state.resolution.branch ? '' : t.value; render(); }
      else switchBranch(t.value);
      return;
    }
    if (role === 'target-server-worktree') {
      switchServerWorktree(t.value);
      return;
    }
  }

  async function switchBranch(branch) {
    if (!branch) return;
    if (state.busy || picking) return;
    message = ''; picking = true;
    render();
    try {
      var res = await GB.rpc('game.switchBranch', { branch: branch }, 60000);
      showMessage((res && res.message) || (res && res.ok ? 'Switched.' : 'Failed.'));
      await GB.actions.refreshProjects();
      if (GB.actions.refreshProject) await GB.actions.refreshProject();
    } catch (e) {
      showMessage(GB.errorText(e));
    } finally {
      picking = false;
      render();
    }
  }

  async function switchServerWorktree(remotePath) {
    if (!remotePath) return;
    if (state.busy || picking) return;
    var serverTarget = (state.resolution && state.resolution.serverTarget) || '';
    message = ''; picking = true;
    showMessage('Mirroring that worktree…');
    try {
      var localPath = '';
      var res = await GB.rpc('mirror.list');
      var mirrors = (res && res.mirrors) || [];
      for (var i = 0; i < mirrors.length; i++) {
        var m = mirrors[i];
        if (m && m.target === serverTarget && m.remotePath === remotePath) { localPath = m.localPath; break; }
      }
      if (!localPath) {
        var res2 = await GB.rpc('mirror.add', { target: serverTarget, remotePath: remotePath, mode: state.resolution && state.resolution.readOnly ? 'one-way' : 'two-way' }, 120000);
        if (!res2 || !res2.ok) {
          showMessage((res2 && res2.message) || 'Mirror failed.');
          return;
        }
        localPath = res2.localPath;
      }
      await GB.actions.selectProject(localPath);
    } catch (e) {
      showMessage(GB.errorText(e));
    } finally {
      picking = false;
      lastHtml = '';
      render();
    }
  }

  function mount(container) {
    containerEl = container;
    lastHtml = '';
    container.addEventListener('click', onClick);
    container.addEventListener('change', onChange);
    render();
  }

  function mountHeader(selects, alerts) {
    if (selectsEl === selects && alertsEl === alerts) return;
    selectsEl = selects; alertsEl = alerts;
    lastSelectsHtml = ''; lastAlertsHtml = '';
    if (selectsEl) { selectsEl.addEventListener('click', onClick); selectsEl.addEventListener('change', onChange); }
    if (alertsEl) { alertsEl.addEventListener('click', onClick); alertsEl.addEventListener('change', onChange); }
    render();
  }

  function hasFocusedInput() {
    var ae = document.activeElement;
    return !!(containerEl && ae && ae.tagName === 'INPUT' && containerEl.contains(ae));
  }

  function update(newState) {
    state = { resolution: newState.resolution, busy: newState.busy, session: newState.session !== false };
    ensureHostNames(newState.resolution);
    var next = (newState.resolution && newState.resolution.activePath) || '';
    if (next !== shownPath) { shownPath = next; message = ''; pendingBranch = ''; }
    render();
  }

  function setMirrors(list) {
    mirrors = Array.isArray(list) ? list.slice() : [];
    if (GB.mirrorMenu && GB.mirrorMenu.setMirrors) GB.mirrorMenu.setMirrors(mirrors);
    lastHtml = ''; lastAlertsHtml = '';
    render();
  }

  GB.targetCard = { mount: mount, mountHeader: mountHeader, update: update, setMirrors: setMirrors };
})();
