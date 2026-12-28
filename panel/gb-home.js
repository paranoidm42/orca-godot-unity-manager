(function () {
  'use strict';

  let containerEl = null;
  let hadSession = false;
  let remoteOpen = false;
  let picking = false;
  let mirrors = [];
  let mirrorsError = '';
  let hostNames = {};
  function badgeName(target) {
    if (!target) return '';
    const n = hostNames[target];
    if (n && n.indexOf('gb-') !== 0) return n;
    return target.indexOf('gb-') !== 0 ? target : (n || '');
  }
  const mountedForms = new WeakSet();



  function projectPath(project) {
    if (!project) return '';
    return project.path || '';
  }

  function mirrorInfo(m) {
    if (!m) return null;
    return {
      name: m.name || '',
      remotePath: m.remotePath || '',
      mode: m.mode || '',
      oneWay: m.oneWay === true || m.mode === 'one-way' || m.mode === 'oneWay',
      target: m.target || ''
    };
  }

  function projectsFrom(state) {
    const seen = new Set();
    const projects = [];
    const add = function (project) {
      if (!project || project.hasProjectFile === false || project.mainPath) return;
      const path = projectPath(project);
      if (!path || seen.has(GB.pathKey(path))) return;
      seen.add(GB.pathKey(path));
      const mirror = mirrors.find(function (m) { return m && GB.pathKey(m.localPath) === GB.pathKey(path); });
      // Labels win over mirror names: project label, then mirror label, then folder name.
      const label = project.label || (mirror && mirror.label) || undefined;
      projects.push(mirror
        ? Object.assign({}, project, { label: label, badge: badgeName(mirror.target || ''), mirror: mirrorInfo(mirror) })
        : Object.assign({}, project, { label: label }));
    };
    const resolution = state && state.resolution;
    if (resolution && Array.isArray(resolution.projects)) {
      resolution.projects.forEach(add);
    }
    if (state && Array.isArray(state.projects)) state.projects.forEach(add);
    mirrors.forEach(function (m) {
      if (!m) return;
      const path = m.localPath || '';
      if (!path || seen.has(GB.pathKey(path))) return;
      seen.add(GB.pathKey(path));
      projects.push({ path: path, label: m.label || GB.folderName(m.remotePath || path), badge: badgeName(m.target || ''), mirror: mirrorInfo(m) });
    });
    return projects;
  }

  function render(state) {
    if (!containerEl) return;
    if (GB.projectMenu && GB.projectMenu.hasFocusInput && GB.projectMenu.hasFocusInput(containerEl)) return;
    const busy = !!(state && state.busy) || picking;
    const projects = projectsFrom(state || GB.state || {});
    const notice = (state || GB.state || {}).notice;
    const firstError = mirrorsError || (notice && notice.tone !== 'success' ? (notice.text || 'error') : '');
    const loading = !(state && state.resolution) && !firstError;
    let html = '<div class="gb-card gb-home">';
    const homeBack = state && state.homeBack;
    if (homeBack) {
      html += '<div class="gb-row"><button type="button" class="gb-btn gb-btn-ghost" data-action="home-back">' + GB.esc('Back to ' + (homeBack.label || 'project')) + '</button></div>';
    }
    html += '<h2 class="gb-home-title">' + GB.helpButton('home') + '<span>Choose a project</span></h2>';
    html += '<div class="gb-stack">';
    if (loading) {
      html += '<p class="gb-muted gb-small">Loading\u2026</p>';
    } else if (projects.length) {
      html += '<div class="gb-stack" data-role="recent-projects" aria-label="Recent projects">';
      projects.forEach(function (project) {
        const path = projectPath(project);
        const label = project.label || GB.folderName(path);
        const mirror = project.mirror || null;
        html += '<div class="gb-home-rowitem">' +
          '<div class="gb-row gb-gap-sm">' +
          '<button type="button" class="gb-btn gb-btn-ghost gb-home-project gb-grow" data-action="home-open" data-path="' + GB.esc(path) + '" data-engine="' + GB.esc(project.engine || '') + '"' + (busy ? ' disabled' : '') + '>' +
          '<span class="gb-row"><span class="gb-home-project-label" data-no-i18n>' + GB.esc(label) + '</span>' +
          (project.badge ? '<span class="gb-badge gb-badge-info">' + GB.esc(project.badge) + '</span>' : '') +
          (project.engine ? '<span class="gb-badge gb-badge-info">' + GB.esc(GB.engineLabel(project.engine)) + '</span>' : '') + '</span>' +
          '<span class="gb-small gb-muted gb-mono gb-trunc">' + GB.esc(path) + '</span></button>' +
          '<button type="button" class="gb-btn gb-btn-sm gb-btn-icon gb-btn-ghost gb-home-menu-toggle" data-action="project-menu-toggle" data-path="' + GB.esc(path) + '" data-label="' + GB.esc(label) + '" data-mirror-name="' + GB.esc(mirror ? mirror.name : '') + '" data-remote-path="' + GB.esc(mirror ? mirror.remotePath : '') + '" data-oneway="' + (mirror && mirror.oneWay ? 'true' : 'false') + '" aria-label="Project actions" aria-haspopup="menu"' + (busy ? ' disabled' : '') + '>…</button>' +
          '</div>' +
          (GB.projectMenu && GB.projectMenu.html ? GB.projectMenu.html({ path: path, label: label, mirror: mirror }) : '') +
          '</div>';
      });
      html += '</div>';
    } else {
      html += '<p class="gb-muted gb-small">No recent projects yet.</p>';
    }
    const prompt = (state || GB.state || {}).enginePrompt;
    if (prompt && prompt.path) {
      html += '<div class="gb-card" data-role="engine-prompt"><p class="gb-small">Godot or Unity?</p>' +
        '<p class="gb-small gb-muted gb-mono gb-trunc">' + GB.esc(prompt.path) + '</p><div class="gb-row">';
      (prompt.engines || []).forEach(function (eng) {
        html += '<button type="button" class="gb-btn gb-grow" data-action="home-engine" data-path="' + GB.esc(prompt.path) + '" data-engine="' + GB.esc(eng) + '"' + (busy ? ' disabled' : '') + '>' + GB.esc(GB.engineLabel(eng) || eng) + '</button>';
      });
      html += '<button type="button" class="gb-btn gb-btn-ghost" data-action="home-engine-cancel"' + (busy ? ' disabled' : '') + '>Cancel</button></div></div>';
    }
    const suggestions = ((state || GB.state || {}).suggestions) || [];
    if (suggestions.length) {
      html += '<div class="gb-stack" data-role="suggestions" aria-label="Suggested projects"><p class="gb-small gb-muted">Suggested projects:</p>';
      suggestions.forEach(function (s) {
        if (!s || !s.path) return;
        html += '<div class="gb-row gb-gap-sm"><button type="button" class="gb-btn gb-btn-ghost gb-grow" data-action="home-suggestion" data-path="' + GB.esc(s.path) + '" data-engine="' + GB.esc(s.engine || '') + '"' + (busy ? ' disabled' : '') + '><span class="gb-row"><span>' + GB.esc(GB.folderName(s.path)) + '</span>' +
          '<span class="gb-badge gb-badge-info">' + GB.esc(GB.engineLabel(s.engine) || s.engine || '') + '</span></span>' +
          '<span class="gb-small gb-muted gb-mono gb-trunc">' + GB.esc(s.path) + '</span></button></div>';
      });
      html += '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="home-suggestions-cancel"' + (busy ? ' disabled' : '') + '>Dismiss suggestions</button></div>';
    }
    html += '<div class="gb-row">';
    html += '<button type="button" class="gb-btn gb-home-local gb-grow" data-action="home-local"' + (busy ? ' disabled' : '') + '>' + GB.icon('folder') + '<span>Local project</span></button>';
    html += '<button type="button" class="gb-btn gb-home-remote gb-grow" data-action="home-remote" aria-expanded="' + (remoteOpen ? 'true' : 'false') + '"' + (busy ? ' disabled' : '') + '>' + GB.icon('server') + '<span>Remote project</span></button>';
    html += '</div>';
    html += '<div data-role="remote-form"' + (remoteOpen ? '' : ' hidden') + '></div>';
    if (remoteOpen) html += '<div class="gb-row"><button type="button" class="gb-btn gb-btn-ghost" data-action="home-remote-cancel"' + (busy ? ' disabled' : '') + '>Cancel</button></div>';
    html += '</div></div>';
    GB.setHtml(containerEl, html);
    if (remoteOpen && GB.remoteForm && GB.remoteForm.mount) {
      const formEl = containerEl.querySelector('[data-role="remote-form"]');
      if (formEl && !mountedForms.has(formEl)) {
        mountedForms.add(formEl);
        GB.remoteForm.mount(formEl);
      }
    }
  }

  async function pickLocal() {
    if (picking) return;
    picking = true;
    render(GB.state);
    try {
      const result = await GB.rpc('game.pickFolder', undefined, 120000);
      if (result && result.ok && result.path) {
        await GB.actions.selectProject(result.path);
      } else if (result && result.message) {
        GB.notice(result.message, false);
      }
    } catch (error) {
      GB.notice(GB.errorText(error), false);
    } finally {
      picking = false;
      render(GB.state);
    }
  }

  function onClick(event) {
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    const button = target.closest('button[data-action]');
    if (!button || !containerEl.contains(button)) return;
    const action = button.getAttribute('data-action');
    if (action === 'home-open') {
      const path = button.getAttribute('data-path') || '';
      const eng = button.getAttribute('data-engine') || '';
      if (path) GB.actions.selectProject(path, eng || undefined);
    } else if (action === 'home-engine') {
      const path = button.getAttribute('data-path') || '';
      const eng = button.getAttribute('data-engine') || '';
      if (path && eng) GB.actions.selectProject(path, eng);
    } else if (action === 'home-suggestion') {
      const path = button.getAttribute('data-path') || '';
      const eng = button.getAttribute('data-engine') || '';
      if (path) GB.actions.selectProject(path, eng || undefined);
    } else if (action === 'home-engine-cancel') {
      if (GB.actions.clearEnginePrompt) GB.actions.clearEnginePrompt(); else GB.set({ enginePrompt: null });
    } else if (action === 'home-suggestions-cancel') {
      if (GB.actions.clearSuggestions) GB.actions.clearSuggestions(); else GB.set({ suggestions: [] });
    } else if (action === 'home-local') {
      pickLocal();
    } else if (action === 'home-remote') {
      remoteOpen = !remoteOpen;
      render(GB.state);
    } else if (action === 'home-remote-cancel') {
      remoteOpen = false;
      render(GB.state);
    } else if (action === 'home-back') {
      if (GB.shell && GB.shell.restoreSession) GB.shell.restoreSession();
    }
  }

  function onKeydown(event) {
    if (!event || event.key !== 'Escape') return;
    if (remoteOpen) { remoteOpen = false; render(GB.state); return; }
    const prompt = GB.state && GB.state.enginePrompt;
    if (prompt && prompt.path) {
      if (GB.actions.clearEnginePrompt) GB.actions.clearEnginePrompt(); else GB.set({ enginePrompt: null });
      return;
    }
    // No form open: Escape goes back to the session left via "Add or manage projects".
    if (GB.shell && GB.shell.restoreSession) GB.shell.restoreSession();
  }

  async function loadMirrors() {
    try {
      const res = await GB.rpc('mirror.list', undefined, 60000);
      mirrors = (res && res.mirrors) || [];
    } catch (error) {
      mirrorsError = GB.errorText(error);
    }
    try {
      const hr = await GB.rpc('hosts.list', {});
      hostNames = (hr && hr.names) || {};
    } catch (_) {}
    render(GB.state);
  }

  async function refreshAll() {
    if (GB.actions && GB.actions.refreshProjects) await GB.actions.refreshProjects();
    await loadMirrors();
  }

  GB.registerView('home', {
    mount: function (container) {
      containerEl = container;
      if (containerEl) {
        containerEl.addEventListener('click', onClick);
        containerEl.addEventListener('keydown', onKeydown);
      }
      if (GB.projectMenu && GB.projectMenu.configure) GB.projectMenu.configure({ refresh: refreshAll });
      render(GB.state);
      loadMirrors();
    },
    update: function (state) {
      if (hadSession && !state.session) loadMirrors();
      hadSession = !!state.session;
      render(state);
    }
  });
  GB.homeView = { render: render, refreshMirrors: loadMirrors, refreshAll: refreshAll, projectsFrom: projectsFrom };
})();
