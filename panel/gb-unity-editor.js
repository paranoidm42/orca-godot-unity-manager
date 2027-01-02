(function () {
  'use strict';
  // SOLID: Play card (game-first, via unity.play.*) + collapsed Editor card (existing logic).
  // The Unity tab never opens the Editor window from Play.
  var BADGE = { closed: 'Closed', starting: 'Starting', ready: 'Ready', window: 'Open in a window' };
  var PHASE = { idle: 'Idle', sync: 'Copying changes', unity: 'Starting Unity in the background', build: 'Preparing the game', run: 'Running', ready: 'Ready to play', failed: 'The game could not be prepared', stopped: 'Stopped' };
  function createCard(el, slots) {
    slots = slots || {};
    var S = { el: el, slots: slots, root: '', state: 'closed', pid: null, message: '', busy: '', compile: null, consoleEntries: null, needsPipeline: false, pendingConsent: false, error: '', timer: null, tick: null, visible: false, gen: 0, startedAt: 0, lastReadyMs: null, playJob: null, playTimer: null, playAuto: false, playError: '', orientation: null };
    function rootOf(state) { if (GB.activeEngine(state) !== 'unity') return ''; return (state && state.resolution && state.resolution.activePath) || (state && state.projectPath) || ''; }
    function dataOf(r) { return r && r.data != null ? r.data : r; }
    function publish() { GB.unityEditorState = S.state; GB.unityEditorPid = S.pid; }
    function badge() { return '<span class="gb-badge">' + GB.esc(BADGE[S.state] || S.state) + '</span>'; }
    function fmtErr(e) {
      if (typeof e === 'string') return e;
      if (!e || typeof e !== 'object') return String(e == null ? '' : e);
      var loc = e.file ? e.file + (e.line != null && e.line !== '' ? ':' + e.line : '') : '';
      var txt = [e.code, e.message].filter(Boolean).join(' ');
      return (loc + ' ' + txt).trim();
    }
    function compileHtml() {
      if (!S.compile) return '';
      var errs = S.compile.errors || [];
      if (!errs.length) return '<p class="gb-small">' + GB.esc(S.compile.ok === false && S.compile.message && !/success|succeeded/i.test(S.compile.message) ? S.compile.message : 'No compile errors') + '</p>';
      return errs.map(function (e) { return '<p class="gb-small gb-mono">' + GB.esc(fmtErr(e)) + '</p>'; }).join('');
    }
    function playErrorsHtml() {
      var j = S.playJob || {};
      var errs = j.errors || [];
      // Only unfinished code is expected while someone is typing; a missing Unity or licence still shows as an error.
      if (j.auto && errs.some(function (e) { return /error CS\d+|\bCS\d{4}\b|compile error/i.test(fmtErr(e)); })) return '<div data-role="play-errors"><p class="gb-small gb-muted">Code is not ready yet. It is tried again after the next change.</p><p class="gb-small gb-mono gb-muted">' + GB.esc(fmtErr(errs[0])) + '</p></div>';
      if (!errs.length) return '';
      var seen = {}, distinct = [];
      errs.forEach(function (e) { var t = fmtErr(e); if (t && !seen[t]) { seen[t] = 1; distinct.push(t); } });
      var h = distinct.slice(0, 3).map(function (e) { return '<p class="gb-small gb-mono gb-play-error">' + GB.esc(e) + '</p>'; }).join('');
      if (distinct.length > 3) h += '<p class="gb-small gb-muted">+' + (distinct.length - 3) + ' more</p>';
      return '<div data-role="play-errors">' + h + '</div>';
    }
    function playStatusLine() {
      var j = S.playJob;
      if (!j || !j.phase || j.phase === 'idle') return 'Runs the game in its own window. Unity stays out of sight.';
      if (j.phase === 'run' && !j.running && !j.waiting) return 'Game closed';
      var label = j.waiting ? 'Opens when ready' : j.auto && j.running && j.phase !== 'run' ? 'Preparing in the background' : PHASE[j.phase] || j.phase;
      if (!j.running || j.phase === 'run') return label;
      var secs = Math.max(0, Math.floor((Date.now() - j.startedAt) / 1000));
      var estimate = j.expectedMs && !j.firstTime && secs * 1000 <= j.expectedMs ? ' of about ' + Math.max(1, Math.round(j.expectedMs / 1000)) + 's' : '';
      return label + ' \u00b7 ' + secs + 's' + estimate
        + (j.firstTime ? ' \u00b7 The first run takes several minutes, later ones seconds' : '');
    }
    function consoleHtml() {
      if (!S.consoleEntries) return '';
      var list = S.consoleEntries.slice(-50);
      if (!list.length) return '<p class="gb-muted gb-small">Console is empty.</p>';
      return list.map(function (e) {
        var level = e.level || e.logType || 'log';
        var stack = e.stackTrace || e.stack || '';
        var h = '<div class="gb-small"><span class="gb-badge">' + GB.esc(level) + '</span> ' + GB.esc(e.message || '') + '</div>';
        if (stack) h += '<details><summary class="gb-small">Stack</summary><pre class="gb-mono gb-small">' + GB.esc(stack) + '</pre></details>';
        return h;
      }).join('');
    }
    function renderPlay() {
      var j = S.playJob, running = !!(j && j.running), busy = S.busy === 'play' || S.busy === 'play-stop';
      var playing = !!(j && j.phase === 'run' && running);
      var waiting = !!(j && j.waiting);
      var extra = '';
      if (S.playError) extra += '<div class="gb-callout gb-callout-danger"><div class="gb-callout-body">' + GB.esc(S.playError) + '</div></div>';
      extra += playErrorsHtml();
      var jobOrientation = j && (j.orientation === 'portrait' || j.orientation === 'landscape') ? j.orientation : '';
      var card = GB.playKit.runCard({
        playAction: 'play-play', playLabel: 'Play',
        restartAction: 'play-play', stopAction: 'play-stop',
        editorAction: 'ue-open', editorLabel: 'Editor', editorIcon: 'gear', editorTitle: 'Open Unity',
        segments: [{ value: 'portrait', label: 'Portrait' }, { value: 'landscape', label: 'Landscape' }],
        segmentAction: 'play-orientation', selected: S.orientation || jobOrientation,
        switchHtml: '<label class="gb-switch"><input type="checkbox" class="gb-switch-input" data-role="play-auto"' + (S.playAuto ? ' checked' : '') + '><span class="gb-switch-track"></span><span class="gb-switch-text">Keep the game ready in the background</span></label><div data-role="play-scene-host"></div>',
        statusRole: 'play-status', statusText: playStatusLine(),
      });
      // Errors inside the run card, before its closing tag.
      var html = extra ? card.replace(/<\/section>\s*$/, extra + '</section>') : card;
      // runCard has no disabled option: big Play (1st play-play) disabled while busy;
      // Restart icon (2nd play-play) enabled only while the game runs (phase run).
      var seen = 0;
      html = html.replace(/data-action="play-play"/g, function () {
        seen++;
        var dis = seen === 1 ? (busy || waiting || playing) : (busy || !playing);
        return dis ? 'data-action="play-play" disabled' : 'data-action="play-play"';
      });
      if (busy || !running) html = html.replace(/data-action="play-stop"/, 'data-action="play-stop" disabled');
      return html;
    }
    function renderTests() {
      var dis = !!S.busy, canAsk = S.state === 'ready' || (S.state === 'window' && S.pid != null);
      var h = '<div class="gb-row gb-wrap">'
        + '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="ue-compile"' + (dis || !canAsk ? ' disabled' : '') + '>' + (S.busy === 'compile' ? 'Checking…' : 'Check code') + '</button>'
        + '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="ue-console"' + (dis || !canAsk ? ' disabled' : '') + '>Console</button></div>';
      return h + compileHtml() + consoleHtml() + renderEditor();
    }
    function renderEditor() {
      var win = S.state === 'window', dis = !!S.busy;
      var h = '<div class="gb-stack"><div class="gb-row gb-wrap">' + badge() + '</div>';
      if (S.state === 'starting') {
        var secs = S.startedAt ? Math.max(0, Math.floor((Date.now() - S.startedAt) / 1000)) : 0;
        h += '<div class="gb-small gb-muted">Starting… ' + secs + 's' + (S.lastReadyMs != null ? ' \u00b7 Last start: ' + Math.round(S.lastReadyMs / 1000) + 's' : '') + '</div>';
      } else if (S.lastReadyMs != null) h += '<div class="gb-small gb-muted">Last start: ' + Math.round(S.lastReadyMs / 1000) + 's</div>';
      if (S.pid != null) h += '<div class="gb-small gb-muted">PID ' + GB.esc(S.pid) + '</div>';
      if (S.message) h += '<p class="gb-small">' + GB.esc(S.message) + '</p>';
      if (S.error) h += '<div class="gb-callout gb-callout-danger"><div class="gb-callout-body">' + GB.esc(S.error) + '</div></div>';
      if (S.pendingConsent || S.needsPipeline) {
        h += '<div class="gb-callout gb-callout-warning"><div class="gb-callout-title">Pipeline package needed</div><div class="gb-callout-body">This project is missing com.unity.pipeline. Installing it changes Packages/manifest.json.</div><div class="gb-row gb-wrap">'
          + '<button type="button" class="gb-btn gb-btn-primary gb-btn-sm" data-action="ue-pipeline-allow">Allow</button>'
          + '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="ue-pipeline-cancel">Cancel</button></div></div>';
      }
      h += '<div class="gb-row gb-wrap">'
        + '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="ue-start"' + (dis || S.state !== 'closed' ? ' disabled' : '') + '>Start in background</button>'
        + '<button type="button" class="gb-btn gb-btn-danger gb-btn-sm" data-action="ue-stop"' + (S.busy === 'stop' || (S.state === 'closed' && !S.busy) ? ' disabled' : '') + '>Stop</button>'
        + '</div></div>';
      return h;
    }
    function setSlot(slot, h) { if (slot && slot._gbHtml !== h) { slot.innerHTML = h; slot._gbHtml = h; } }
    // One persistent scene host per card: setSlot replaces the run HTML on
    // every status change, so the mounted select is moved (not rebuilt)
    // into the new placeholder after each run-slot redraw.
    var sceneHost = null;
    function placeSceneHost() {
      if (!GB.playScene || !S.slots.run || typeof S.slots.run.querySelector !== 'function') return;
      var ph = S.slots.run.querySelector('[data-role="play-scene-host"]');
      if (!ph) return;
      var fresh = !sceneHost;
      if (fresh) {
        sceneHost = document.createElement('div');
        sceneHost.setAttribute('data-role', 'play-scene-host');
      }
      if (ph !== sceneHost && typeof ph.appendChild === 'function') ph.appendChild(sceneHost);
      if (fresh) GB.playScene.mount(sceneHost); // after attaching: hosts outside the document are dropped
    }
    function render() {
      setSlot(S.slots.run, renderPlay());
      placeSceneHost();
      setSlot(S.slots.editor, renderEditor());
      setSlot(S.slots.tests, renderTests());
    }
    function applyStatus(r) {
      var d = dataOf(r) || {};
      var prev = S.state;
      if (d.state && d.state !== S.state) { S.state = d.state; S.error = ''; }
      if (prev === 'starting' && S.state === 'ready' && S.startedAt && S.lastReadyMs == null) S.lastReadyMs = Date.now() - S.startedAt;
      if (d.lastReadyMs != null) S.lastReadyMs = d.lastReadyMs;
      if (d.job) applyEditorJob(d);
      if (d.pid !== undefined) S.pid = d.pid;
      if (d.message) S.message = d.message;
      publish();
    }
    function fetchStatus() {
      if (S.asking) return Promise.resolve();
      S.asking = true;
      var g = S.gen, root = S.root;
      return GB.rpc('unity.editor.status', root ? { root: root } : undefined).then(function (r) {
        if (g !== S.gen || root !== S.root) return;
        applyStatus(r); render();
      }).catch(function () {}).then(function () { S.asking = false; if (S.root && root !== S.root) fetchStatus(); });
    }
    function stopPoll() { if (S.timer) { clearInterval(S.timer); S.timer = null; } }
    function syncPoll() {
      var should = S.visible && !!S.root;
      if (should && !S.timer) S.timer = setInterval(function () { if (S.visible) fetchStatus(); }, 10000);
      if (!should) stopPoll();
      if (S.state === 'starting' && !S.tick) S.tick = setInterval(function () { render(); }, 1000);
      if (S.state !== 'starting' && S.tick) { clearInterval(S.tick); S.tick = null; }
      syncPlayPoll();
    }
    // Play job: polled each second, only while running.
    function syncPlayPoll() {
      var running = !!(S.playJob && (S.playJob.running || S.playJob.waiting));
      if (running && !S.playTimer) S.playTimer = setInterval(function () { fetchPlayJob(); render(); }, 1000);
      if (!running && S.playTimer) { clearInterval(S.playTimer); S.playTimer = null; }
    }
    function applyPlayJob(j) { if (j) S.playJob = j; syncPlayPoll(); }
    function fetchPlayJob() {
      var g = S.gen;
      return GB.rpc('unity.play.job').then(function (r) {
        if (g !== S.gen) return;
        var j = r && (r.job != null ? r.job : (r.data && r.data.job));
        if (j !== undefined) applyPlayJob(j);
        render();
      }).catch(function () {});
    }
    function fetchPlayAuto() {
      var g = S.gen;
      return GB.rpc('unity.play.auto', {}).then(function (r) {
        if (g !== S.gen) return;
        var d = dataOf(r) || {};
        if (typeof d.enabled === 'boolean') { S.playAuto = d.enabled; render(); }
      }).catch(function () {});
    }
    function applyEditorJob(r) {
      var j = r && r.job;
      if (!j) return;
      if (j.lastReadyMs != null) S.lastReadyMs = j.lastReadyMs;
      if (j.startedAt) S.startedAt = j.startedAt;
      if (j.running) S.state = 'starting';
      else if (S.state === 'starting' && j.message === 'Start cancelled.') { S.state = 'closed'; if (j.message) S.message = j.message; }
    }
    function reset(root) {
      S.gen++; S.root = root || ''; S.state = 'closed'; S.pid = null; S.message = ''; S.busy = ''; S.compile = null; S.consoleEntries = null; S.needsPipeline = false; S.pendingConsent = false; S.error = ''; S.startedAt = 0; S.playJob = null; S.playError = ''; S.orientation = null; if (S.playTimer) { clearInterval(S.playTimer); S.playTimer = null; } publish();
    }
    function input() { return S.root ? { root: S.root } : undefined; }
    function run(action, value) {
      if (action === 'play-orientation') {
        S.orientation = value === 'landscape' ? 'landscape' : value === 'portrait' ? 'portrait' : null;
        render(); return;
      }
      if (action === 'play-play' || action === 'play-stop') {
        if (S.busy === 'play' || S.busy === 'play-stop') return;
        var pg = S.gen, isStop = action === 'play-stop';
        S.busy = isStop ? 'play-stop' : 'play'; S.playError = ''; render();
        var p = isStop ? GB.rpc('unity.play.stop') : GB.rpc('unity.play.start', Object.assign({}, input(), { orientation: S.orientation }));
        return p.then(function (r) {
          if (pg !== S.gen) return;
          S.busy = '';
          if (r && r.job !== undefined) applyPlayJob(r.job);
          if (r && r.code === 'CLI_MISSING') S.playError = 'Unity CLI missing: winget install Unity.CLI';
          else if (r && r.ok === false && r.message && !(r.job && r.job.errors && r.job.errors.length)) S.playError = r.message;
          syncPlayPoll(); render(); if (!isStop) fetchPlayJob();
        }).catch(function (e) { if (pg === S.gen) { S.busy = ''; S.playError = GB.errorText(e); render(); } });
      }
      if (S.busy) return;
      var g = S.gen;
      function done(r) { if (g !== S.gen) return; S.busy = ''; if (r && (r.code === 'CLI_MISSING')) S.error = 'Unity CLI missing: winget install Unity.CLI'; else if (r && r.ok === false && r.message) S.error = r.message; syncPoll(); render(); }
      function fail(e) { if (g === S.gen) { S.busy = ''; S.error = GB.errorText(e); render(); } }
      if (action === 'ue-open') {
        S.busy = 'open'; S.error = ''; S.startedAt = Date.now(); render();
        GB.rpc('unity.editor.open', Object.assign({}, input(), { play: false })).then(function (r) {
          if (g !== S.gen) return;
          if (r && r.message) S.message = r.message;
          applyEditorJob(r); publish(); done(r); fetchStatus();
        }).catch(fail);
      } else if (action === 'ue-start' || action === 'ue-pipeline-allow') {
        S.busy = 'start'; S.error = ''; S.pendingConsent = false; S.needsPipeline = false; render();
        var inp = input() || {}; if (action === 'ue-pipeline-allow') { inp.consentPipeline = true; }
        GB.rpc('unity.editor.start', inp).then(function (r) {
          if (g !== S.gen) return;
          if (r && r.needsPipeline) { S.needsPipeline = true; S.pendingConsent = true; if (r.message) S.message = r.message; }
          if (r && r.message && !(r.needsPipeline)) S.message = r.message;
          if (r && r.job && r.job.running) { S.state = 'starting'; if (!S.startedAt) S.startedAt = Date.now(); }
          applyEditorJob(r);
          publish(); done(r); fetchStatus();
        }).catch(fail);
      } else if (action === 'ue-pipeline-cancel') {
        S.needsPipeline = false; S.pendingConsent = false; S.message = 'Start cancelled: pipeline package not allowed.'; render();
      } else if (action === 'ue-stop') {
        S.busy = 'stop'; render();
        GB.rpc('unity.editor.stop', input()).then(function (r) { if (r && r.message) S.message = r.message; done(r); fetchStatus(); }).catch(fail);
      } else if (action === 'ue-compile') {
        S.busy = 'compile'; S.error = ''; render();
        GB.rpc('unity.editor.compile', input()).then(function (r) {
          if (g !== S.gen) return;
          S.compile = dataOf(r) || r;
          if (r && r.needsPipeline) { S.needsPipeline = true; S.pendingConsent = true; }
          done(r);
        }).catch(fail);
      } else if (action === 'ue-console') {
        S.busy = 'console'; S.error = ''; render();
        GB.rpc('unity.editor.console', input()).then(function (r) {
          if (g !== S.gen) return;
          var d = dataOf(r) || {};
          S.consoleEntries = d.entries || (Array.isArray(d) ? d : []);
          done(r);
        }).catch(fail);
      }
    }
    el.addEventListener('click', function (ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest('[data-action]') : null;
      if (!t || !el.contains(t)) return;
      run(t.getAttribute('data-action'), t.getAttribute && t.getAttribute('data-value'));
    });
    el.addEventListener('keydown', function (ev) {
      if (ev && ev.key === 'Escape' && (S.pendingConsent || S.needsPipeline) && !S.busy) run('ue-pipeline-cancel');
    });
    el.addEventListener('change', function (ev) {
      var t = ev.target;
      if (!t || !t.getAttribute || t.getAttribute('data-role') !== 'play-auto') return;
      var enabled = !!t.checked, g = S.gen;
      S.playAuto = enabled; render();
      GB.rpc('unity.play.auto', { enabled: enabled }).then(function (r) {
        if (g !== S.gen) return;
        var d = dataOf(r) || {};
        if (typeof d.enabled === 'boolean') S.playAuto = d.enabled;
        render();
      }).catch(function () { if (g === S.gen) { S.playAuto = !enabled; render(); } });
    });
    return {
      update: function (state) {
        state = state || GB.state;
        var root = rootOf(state);
        var vis = !!(state && state.view === 'unity');
        if (root !== S.root) { reset(root); render(); if (root) { fetchStatus(); fetchPlayJob(); fetchPlayAuto(); } }
        S.visible = vis; syncPoll(); render();
        if (GB.playScene) GB.playScene.update(state);
      },
      getState: function () { return S.state; },
      getPlayJob: function () { return S.playJob; },
      destroy: function () { S.gen++; stopPoll(); if (S.playTimer) { clearInterval(S.playTimer); S.playTimer = null; } if (S.tick) { clearInterval(S.tick); S.tick = null; } },
    };
  }
  GB.unityEditorCard = {
    mount: function (el, slots) {
      if (!el) return null;
      if (el._ueCard) return el._ueCard;
      var card = createCard(el, slots); el._ueCard = card; card.update(GB.state); return card;
    },
  };
})();
