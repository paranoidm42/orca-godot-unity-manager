(function () {
  'use strict';

  // Shared Unity build card for the Android and Web tabs (SOLID: single
  // responsibility) - build request, helper consent, job polling and result
  // hints. Passwords live only in the DOM inputs and a closure payload;
  // they are never written to GB.state or storage.
  // One shared editor-status poll per root for both build cards (they must not
  // each RPC on their own timer); cards subscribe and are notified together.
  const statusPolls = {};
  function sharedStatusPoll(root, notify) {
    let p = statusPolls[root];
    function fetchNow() {
      if (GB.state.view !== 'android' && GB.state.view !== 'web') return; // nobody sees the cards
      try {
        Promise.resolve(GB.rpc('unity.editor.status', { root: root })).then(function (r) {
          const d = r && r.data != null ? r.data : r;
          p.state = (d && d.state) || ''; p.at = Date.now();
          p.subs.forEach(function (fn) { fn(p.state); });
        }).catch(function () {});
      } catch (e) { /* a failed status read must never break the cards */ }
    }
    if (!p) {
      p = statusPolls[root] = { subs: new Set(), state: '', at: 0, timer: null };
      p.timer = setInterval(fetchNow, 5000);
    }
    p.subs.add(notify);
    if (Date.now() - p.at > 5000) fetchNow();
    else if (p.state) Promise.resolve().then(function () { notify(p.state); });
    return function () {
      p.subs.delete(notify);
      if (!p.subs.size) { clearInterval(p.timer); delete statusPolls[root]; }
    };
  }

  function createCard(rootEl, mode) {
    const isAndroid = mode === 'android';
    const S = {
      rootEl: rootEl, timer: null, job: null, result: null, consent: null,
      pending: null, player: null, busy: false, root: null, editorState: '', editorCheckedAt: 0,
      helperState: '', helperCheckedAt: 0, helperConfirm: false, helperResult: null,
    };

    function val(role) {
      const el = GB.q(rootEl, '[data-role="' + role + '"]');
      return el ? el.value.trim() : '';
    }
    function clearPasswords() {
      ['keystore-pass', 'keyalias-pass'].forEach(function (role) {
        const el = GB.q(rootEl, '[data-role="' + role + '"]');
        if (el) el.value = '';
      });
    }
    function payload(format) {
      const p = {
        format: format,
        development: (GB.q(rootEl, '[data-role="development"]') || {}).checked === true,
        outputDir: val('unity-out-dir') || undefined,
      };
      if (isAndroid) {
        p.versionName = val('unity-ver-name');
        p.versionCode = val('unity-ver-code');
        p.keystorePass = val('keystore-pass') || undefined;
        p.keyaliasPass = val('keyalias-pass') || undefined;
      }
      clearPasswords();
      return p;
    }

    // The worker keeps one last job for all projects.
    function matchesMode(job) {
      if (!job || !job.format) return true;
      return isAndroid ? job.format !== 'web' : job.format !== 'apk' && job.format !== 'aab';
    }
    function ownJob(r) { return r && r.job && r.job.root === S.root && matchesMode(r.job) ? r.job : null; }
    function stopPoll() { if (S.timer) { clearInterval(S.timer); S.timer = null; } }
    function startPoll() {
      stopPoll();
      S.timer = setInterval(function () {
        GB.rpc('unity.buildJob').then(function (r) {
          const j = ownJob(r);
          if (j) S.job = j;
          render();
          if (!j || !j.running) stopPoll();
        }).catch(function () { stopPoll(); });
      }, 3000);
    }

    function send(p) {
      S.busy = true; render();
      return GB.rpc('unity.build', p, 30000).then(function (r) {
        S.busy = false;
        if (r && r.needsConsent) {
          S.consent = { message: r.message || 'Allow the build helper?', helperPath: r.helperPath || '' };
          S.pending = p; render(); return;
        }
        S.consent = null; S.pending = null;
        S.result = r || null;
        if (r && r.job && matchesMode(r.job)) S.job = r.job;
        render();
        if (r && r.ok) startPoll();
      }).catch(function (e) {
        S.busy = false; S.result = { ok: false, message: GB.errorText(e) };
        S.consent = null; S.pending = null; render();
      });
    }

    function hintHtml(hint) {
      if (!hint) return '';
      let h = '<div class="gb-callout gb-callout-warning"><div class="gb-callout-title">' + GB.esc(hint.title || 'Build problem') + '</div><div class="gb-callout-body">'
        + GB.esc(hint.what || '') + (hint.todo ? '<div>What to do: ' + GB.esc(hint.todo) + '</div>' : '') + '</div></div>';
      if (isWebModuleHint(hint)) {
        h += '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="unity-goto-tab">Install the WebGL module in Global settings</button>';
      }
      return h;
    }
    function isWebModuleHint(hint) {
      return !isAndroid && hint && (hint.title === 'Build Support module missing' || /module|WebGL/i.test(hint.title + ' ' + (hint.what || '')) && /module/i.test(hint.title || ''));
    }
    function changedHtml(files) {
      if (!files || !files.length) return '';
      return '<div class="gb-small gb-muted">Project files changed during build: ' + GB.esc(files.join(', ')) + '</div>';
    }
    function statusHtml() {
      const job = S.job; const r = S.result;
      let h = '';
      if (S.consent) {
        h += '<div class="gb-callout gb-callout-warning"><div class="gb-callout-title">Build helper consent</div><div class="gb-callout-body">'
          + GB.esc(S.consent.message) + '</div><div class="gb-row gb-wrap">'
          + '<button type="button" class="gb-btn gb-btn-primary gb-btn-sm" data-action="unity-consent-allow">Allow</button>'
          + '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="unity-consent-cancel">Cancel</button></div></div>';
      }
      if (job && job.running) {
        h += '<div class="gb-callout gb-callout-neutral"><div class="gb-callout-body">' + GB.esc(job.message || 'Build running...') + '</div></div>';
      } else if (job && job.message) {
        const tone = job.ok ? 'gb-callout-success' : 'gb-callout-danger';
        h += '<div class="gb-callout ' + tone + '"><div class="gb-callout-body">' + GB.esc(job.message || '') + '</div></div>';
      } else if (r && r.message) {
        h += '<div class="gb-callout ' + (r.ok ? 'gb-callout-success' : 'gb-callout-danger') + '"><div class="gb-callout-body">' + GB.esc(r.message) + '</div></div>';
      }
      h += hintHtml((job && !job.running && job.hint) || (r && r.hint) || null);
      h += changedHtml((job && !job.running ? job.changedFiles : null) || (job && job.running ? job.changedFiles : null) || (r && r.changedFiles) || null);
      return h;
    }

    function helperHtml() {
      let h = '';
      if (S.helperResult && S.helperResult.message) {
        h += '<div class="gb-callout ' + (S.helperResult.ok ? 'gb-callout-success' : 'gb-callout-danger') + '"><div class="gb-callout-body">' + GB.esc(S.helperResult.message) + '</div></div>';
      }
      if (S.helperState === 'ours') {
        if (S.helperConfirm) {
          h += '<div class="gb-callout gb-callout-warning"><div class="gb-callout-title">Remove build helper?</div><div class="gb-callout-body">The build helper package will be removed from this project. The next build will ask for consent again.</div><div class="gb-row gb-wrap">'
            + '<button type="button" class="gb-btn gb-btn-danger gb-btn-sm" data-action="unity-helper-remove-confirm">Remove helper</button>'
            + '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="unity-helper-remove-cancel">Cancel</button></div></div>';
        } else {
          h += '<button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="unity-helper-remove">Remove build helper</button>';
        }
      }
      return h;
    }

    function render() {
      const job = S.job;
      const running = !!(job && job.running) || S.busy;
      const showPass = isAndroid && S.player && S.player.customKeystore === true;
      let h = '<div class="gb-stack">';
      h += '<div data-role="unity-status">' + statusHtml() + '</div>';
      if (isAndroid) {
        h += '<div class="gb-grid-2">'
          + '<label class="gb-field"><span class="gb-field-label">Version name</span><input class="gb-input gb-mono" data-role="unity-ver-name" placeholder="from Player Settings if empty" /></label>'
          + '<label class="gb-field"><span class="gb-field-label">Version code</span><input class="gb-input gb-mono" data-role="unity-ver-code" inputmode="numeric" /></label></div>';
      }
      h += '<label class="gb-field"><span class="gb-field-label">Output folder</span><input class="gb-input gb-mono" data-role="unity-out-dir" placeholder="default: Builds/' + (isAndroid ? 'Android' : 'Web') + ' inside the project" /></label>';
      h += '<label class="gb-small"><input type="checkbox" data-role="development"> Development build</label>';
      if (showPass) {
        h += '<div class="gb-grid-2">'
          + '<label class="gb-field"><span class="gb-field-label">Keystore password</span><input type="password" class="gb-input gb-mono" data-role="keystore-pass" autocomplete="off" /></label>'
          + '<label class="gb-field"><span class="gb-field-label">Key alias password</span><input type="password" class="gb-input gb-mono" data-role="keyalias-pass" autocomplete="off" /></label></div>'
          + '<div class="gb-field-help">Your project uses a custom keystore. Passwords are sent once for this build and are not stored.</div>';
      }
      h += '<div class="gb-action-grid gb-action-grid-2">';
      if (isAndroid) {
        h += '<button type="button" class="gb-btn gb-btn-primary" data-action="unity-build-apk"' + (running ? ' disabled' : '') + '>' + GB.icon('box') + '<span>Build APK</span></button>';
        h += '<button type="button" class="gb-btn gb-btn-ghost" data-action="unity-build-aab"' + (running ? ' disabled' : '') + '>' + GB.icon('box') + '<span>Build AAB</span></button>';
      } else {
        h += '<button type="button" class="gb-btn gb-btn-primary" data-action="unity-build-web"' + (running ? ' disabled' : '') + '>' + GB.icon('box') + '<span>Build Web</span></button>';
      }
      if (S.editorState === 'ready' || GB.unityEditorState === 'ready') {
        const fmts = isAndroid ? ['apk', 'aab'] : ['web'];
        fmts.forEach(function (f) {
          h += '<button type="button" class="gb-btn gb-btn-ghost" data-action="unity-editor-stop-build" data-format="' + f + '"' + (running ? ' disabled' : '') + ' title="Stop the background Editor, then build"><span>Stop Editor + ' + (f === 'web' ? 'Web' : f.toUpperCase()) + '</span></button>';
        });
      }
      if (job && job.running) {
        h += '<button type="button" class="gb-btn gb-btn-ghost" data-action="unity-build-cancel">' + GB.icon('stop') + '<span>Cancel</span></button>';
      }
      h += '</div>' + helperHtml() + '</div>';
      const sig = h;
      if (rootEl._gbHtml !== sig) {
        // Preserve in-progress input values across re-renders.
        const keep = {};
        rootEl.querySelectorAll('input').forEach(function (inp) {
          const role = inp.getAttribute('data-role');
          if (role && role !== 'development') keep[role] = inp.value;
          if (role === 'development') keep[role] = inp.checked;
        });
        rootEl.innerHTML = h; rootEl._gbHtml = sig;
        Object.keys(keep).forEach(function (role) {
          const inp = rootEl.querySelector('[data-role="' + role + '"]');
          if (!inp) return;
          if (role === 'development') inp.checked = !!keep[role]; else inp.value = keep[role];
        });
      }
    }

    rootEl.addEventListener('click', function (event) {
      const el = event.target instanceof Element ? event.target.closest('[data-action]') : null;
      if (!el || !rootEl.contains(el)) return;
      const action = el.getAttribute('data-action');
      if (action === 'unity-build-apk') send(payload('apk'));
      else if (action === 'unity-build-aab') send(payload('aab'));
      else if (action === 'unity-build-web') send(payload('web'));
      else if (action === 'unity-build-cancel') {
        GB.rpc('unity.buildCancel').then(function (r) { S.result = r; render(); if (r && r.ok) startPoll(); }).catch(function () {});
      } else if (action === 'unity-consent-allow') {
        if (!S.pending) return;
        const p = Object.assign({}, S.pending, { acceptHelper: true });
        S.consent = null; S.pending = null; send(p);
      } else if (action === 'unity-consent-cancel') {
        S.consent = null; S.pending = null; S.result = { ok: false, message: 'Build cancelled: helper not allowed.' }; render();
      } else if (action === 'unity-editor-stop-build') {
        const fmt = el.getAttribute('data-format') || (isAndroid ? 'apk' : 'web');
        const p = payload(fmt);
        S.busy = true; render();
        GB.rpc('unity.editor.stop', S.root ? { root: S.root } : undefined).catch(function () {}).then(function () { S.editorState = 'closed'; send(p); });
      } else if (action === 'unity-helper-remove') {
        S.helperConfirm = true; render();
      } else if (action === 'unity-helper-remove-cancel') {
        S.helperConfirm = false; render();
      } else if (action === 'unity-helper-remove-confirm') {
        S.helperConfirm = false; S.busy = true; render();
        GB.rpc('unity.helper.remove', S.root ? { root: S.root } : undefined).then(function (r) {
          S.busy = false;
          S.helperResult = r || { ok: false, message: 'Could not remove the build helper.' };
          loadHelper(true); render();
        }).catch(function (e) {
          S.busy = false; S.helperResult = { ok: false, message: GB.errorText(e) }; render();
        });
      } else if (action === 'unity-goto-tab') {
        GB.shell.openGlobalSettings();
      }
    });

    function loadHelper(force) {
      const root = S.root;
      if (!root) return;
      if (!force && Date.now() - S.helperCheckedAt <= 5000) return;
      S.helperCheckedAt = Date.now();
      GB.rpc('unity.helper.status', { root: root }).then(function (r) {
        if (root !== S.root) return;
        const d = r && r.data != null ? r.data : r;
        S.helperState = (d && d.state) || '';
        if (S.helperState !== 'ours') S.helperConfirm = false;
        render();
      }).catch(function () {});
    }

    function loadPlayer() {
      if (!isAndroid) return;
      const root = S.root;
      GB.rpc('unity.player').then(function (r) {
        if (root !== S.root) return;
        S.player = r && r.player != null ? r.player : (r && r.customKeystore != null ? r : null);
        render();
      }).catch(function () { S.player = null; render(); });
    }

    return {
      update: function (state) {
        const root = (state && state.resolution && state.resolution.activePath) || '';
        if (GB.activeEngine(state) !== 'unity' || !root) return;
        if (root !== S.statusRoot) {
          if (S.unsubStatus) S.unsubStatus();
          S.statusRoot = root;
          const forRoot = root;
          S.unsubStatus = sharedStatusPoll(root, function (state) {
            if (forRoot !== S.root) return;
            S.editorState = state; render();
          });
        }
        loadHelper(false);
        if (root !== S.root) {
          stopPoll(); clearPasswords(); S.editorState = '';
          Object.assign(S, { root: root, job: null, result: null, consent: null, pending: null, player: null, busy: false, helperState: '', helperConfirm: false, helperResult: null });
          loadPlayer(); loadHelper(true);
          GB.rpc('unity.buildJob').then(function (r) {
            if (root !== S.root) return;
            S.job = ownJob(r); render();
            if (S.job && S.job.running) startPoll();
          }).catch(function () {});
        }
        render();
      },
    };
  }

  const cards = [];
  GB.unityBuildCards = cards;
  GB.unityBuildCard = {
    mount: function (el, mode) {
      if (!el) return null;
      const card = createCard(el, mode);
      cards.push(card);
      card.update(GB.state);
      return card;
    },
  };
})();
