(function () {
  'use strict';

  // Scene picker for the Play card (Godot and Unity share this module).
  // GB.playScene.mount(el) puts a "Scene" label + select into el;
  // GB.playScene.update(state) reloads play.scenes when the project
  // changes (and on window focus) and calls play.setScene on change.

  var hosts = [];
  var loadedRoot = null;
  var hasLoaded = false;
  var lastData = null;
  var focusHooked = false;

  function esc(v) { return GB.esc(v == null ? '' : String(v)); }

  function rootOf(state) {
    state = state || GB.state || {};
    return (state.resolution && state.resolution.activePath)
      || state.projectPath || state.root
      || (state.project && (state.project.projectRoot || state.project.root || state.project.path))
      || '';
  }

  function baseName(p) {
    var s = String(p || '').replace(/\\/g, '/');
    var i = s.lastIndexOf('/');
    return i >= 0 ? s.slice(i + 1) : s;
  }

  function folderOf(p) {
    var s = String(p || '').replace(/\\/g, '/').replace(/^(res:\/\/|Assets\/)/, '');
    var i = s.lastIndexOf('/');
    return i >= 0 ? s.slice(0, i) : '';
  }

  function skeleton(host) {
    host.innerHTML = '<div class="gb-play-scene"><label class="gb-play-scene-label" for="gb-play-scene-select">Scene</label>'
      + '<select class="gb-select gb-grow" data-role="play-scene" aria-label="Scene" disabled>'
      + '<option value="">Main scene</option></select></div>';
    host._gbSceneBuilt = true;
  }

  function selectOf(host) {
    return host && typeof host.querySelector === 'function' ? host.querySelector('[data-role="play-scene"]') : null;
  }

  function render(host, data, root) {
    if (!host) return;
    if (!selectOf(host) || !host._gbSceneBuilt) skeleton(host);
    var sel = selectOf(host);
    if (!sel) return;
    data = data || {};
    var scenes = Array.isArray(data.scenes) ? data.scenes : [];
    var main = data.main || '';
    var selected = data.selected || '';
    // Duplicate base names must show their folder so they stay tellable apart.
    var counts = {};
    scenes.forEach(function (s) { var b = baseName(s); counts[b] = (counts[b] || 0) + 1; });
    var mainLabel = main && !/^uid:\/\//i.test(main) ? 'Main scene (' + baseName(main) + ')' : 'Main scene';
    var html = '<option value="" title="' + esc(main) + '"' + (!selected ? ' selected' : '') + '>' + esc(mainLabel) + '</option>';
    scenes.forEach(function (s) {
      if (s === main) return;
      var b = baseName(s);
      var label = counts[b] > 1 && folderOf(s) ? b + ' (' + folderOf(s) + ')' : b;
      html += '<option value="' + esc(s) + '" title="' + esc(s) + '"' + (selected === s ? ' selected' : '') + '>' + esc(label) + '</option>';
    });
    sel.innerHTML = html;
    sel.value = selected || '';
    sel.title = selected || main || '';
    sel.disabled = !root;
    if (GB.select && typeof GB.select.refresh === 'function') { try { GB.select.refresh(host); } catch (e) {} }
  }

  function disconnected(h) {
    try {
      if (h.isConnected === false) return true;
      var d = typeof document !== 'undefined' ? document : null;
      if (d && typeof d.contains === 'function' && h.parentNode && !d.contains(h)) return true;
    } catch (e) {}
    return false;
  }

  function prune(keep) {
    hosts = hosts.filter(function (h) { return h === keep || !disconnected(h); });
  }

  function load(root, force) {
    prune();
    var r = (root !== undefined ? root : loadedRoot) || '';
    var targets = hosts.slice();
    if (!targets.length) return Promise.resolve();
    if (!force && hasLoaded && r === loadedRoot) return Promise.resolve();
    loadedRoot = r;
    hasLoaded = true;
    var input = r ? { root: r } : undefined;
    return GB.rpc('play.scenes', input).then(function (res) {
      lastData = res || {};
      targets.forEach(function (h) { render(h, lastData, r); });
    }).catch(function () {
      lastData = {};
      targets.forEach(function (h) { render(h, {}, r); });
    });
  }

  function onFocus() { void load(loadedRoot || rootOf(), true); }

  function hookFocus() {
    if (focusHooked) return;
    focusHooked = true;
    try { if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('focus', onFocus); } catch (e) {}
    try { if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('visibilitychange', function () { if (!document.hidden) onFocus(); }); } catch (e) {}
  }

  function mount(el) {
    if (!el) return null;
    prune(el);
    if (hosts.indexOf(el) < 0) hosts.push(el);
    if (!el._gbSceneBuilt || !selectOf(el)) skeleton(el);
    if (!el._gbSceneWired) {
      el._gbSceneWired = true;
      el.addEventListener('change', function (ev) {
        var t = ev && ev.target;
        if (!t || !t.dataset || t.dataset.role !== 'play-scene') return;
        var scene = t.value || '';
        var root = loadedRoot || rootOf();
        var input = { scene: scene };
        if (root) input.root = root;
        GB.rpc('play.setScene', input).then(function (r) {
          if (r && r.ok === false && r.message && GB.notice) GB.notice(r.message, false);
        }).catch(function (e) { if (GB.notice && GB.errorText) GB.notice(GB.errorText(e), false); });
      });
    }
    hookFocus();
    // A host mounted after the data loaded gets that data at once.
    if (hasLoaded && lastData) render(el, lastData, loadedRoot);
    else void load(rootOf(), false);
    return el;
  }

  function update(state) {
    prune();
    if (!hosts.length) return;
    var root = rootOf(state);
    // Unity re-renders its Play card HTML; rebuild a wiped host in place.
    hosts.forEach(function (h) { if (!h._gbSceneBuilt || !selectOf(h)) skeleton(h); });
    if (root !== loadedRoot) { loadedRoot = null; void load(root, true); }
  }

  GB.playScene = { mount: mount, update: update };
})();
