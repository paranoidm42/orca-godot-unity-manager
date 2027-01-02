(function () {
  'use strict';
  var rootEl = null;
  var hosts = [], links = [], scans = {}, names = {};
  var busy = false, loaded = false, restoring = false, restoreTimer = null;
  var msg = '', formOpen = false;

  function displayName(target) { var n = names[target]; if (n && n.indexOf('gb-') !== 0) return n; if (target && target.indexOf('gb-') !== 0) return target; return n || target || ''; }
  function serverSerials() {
    var set = {};
    Object.keys(scans).forEach(function (t) { (scans[t] || []).forEach(function (d) { if (d && d.serial) set[d.serial] = true; }); });
    (links || []).forEach(function (l) { if (l && l.serial) set[l.serial] = true; });
    return set;
  }
  function listedLocalSerials() {
    var set = {};
    Object.keys(scans).forEach(function (t) { (scans[t] || []).forEach(function (d) { if (d && d.localSerial) set[d.localSerial] = true; }); });
    (links || []).forEach(function (l) { if (l && l.localPort != null) set['127.0.0.1:' + l.localPort] = true; });
    return set;
  }
  function connectedElsewhere(hst, serial) {
    var found = false;
    (links || []).forEach(function (l) { if (l && l.target !== hst && l.serial === serial) found = true; });
    if (found) return true;
    Object.keys(scans).forEach(function (t) { if (t !== hst) (scans[t] || []).forEach(function (d) { if (d && d.serial === serial && d.localSerial) found = true; }); });
    return found;
  }
  function phoneRow(hst, dev, dis) {
    var disabled = !!dis;
    var details = [dev.serial, dev.address || dev.localSerial || dev.serial].filter(function (v, i, a) { return v && a.indexOf(v) === i; });
    var menu = [], primary = null, badge = '', tone = 'off', sub = dev.state || '', inUse = false;
    if (dev.localSerial) {
      var selected = GB.state && GB.state.androidSerial === dev.localSerial;
      if (dev.localState === 'device') {
        tone = 'on'; sub = 'Server · connected';
        if (selected) { inUse = true; badge = 'In use'; }
        else primary = { label: 'Use', action: 'phone-use', kind: 'success', data: { target: hst, serial: dev.serial, 'local-serial': dev.localSerial } };
      } else {
        tone = 'warn'; sub = 'Server · offline';
        primary = { label: 'Reconnect', action: 'reconnect', kind: 'ghost', data: { target: hst, serial: dev.serial } };
      }
      menu.push({ label: 'Disconnect', action: 'disconnect', data: { target: hst, serial: dev.serial } });
      if (!primary || primary.action !== 'reconnect') menu.push({ label: 'Reconnect', action: 'reconnect', data: { target: hst, serial: dev.serial } });
    } else if (connectedElsewhere(hst, dev.serial)) {
      tone = 'off'; sub = 'Connected another way';
      menu.push({ label: 'Connect', action: 'connect', data: { target: hst, serial: dev.serial } });
    } else if (dev.state === 'device') {
      sub = 'Not connected';
      primary = { label: 'Connect', action: 'connect', kind: 'success', data: { target: hst, serial: dev.serial } };
    } else if (dev.state) {
      tone = 'warn'; badge = dev.state;
      if (dev.state === 'offline') menu.push({ label: 'Reconnect', action: 'reconnect', data: { target: hst, serial: dev.serial } });
      else if (dev.state === 'device') menu.push({ label: 'Connect', action: 'connect', data: { target: hst, serial: dev.serial } });
    }
    menu.forEach(function (m) { m.disabled = disabled; });
    return GB.deviceRow({
      key: 'host:' + hst + ':' + dev.serial, name: String(dev.model || dev.serial).replace(/_/g, ' '), sub: sub, tone: tone,
      inUse: inUse, badge: badge || null, primary: primary, menu: menu, details: details, disabled: disabled,
    });
  }
  function renderList() {
    if (!rootEl) return;
    var listEl = rootEl.querySelector('[data-role="hosts-list"]');
    var hintEl = rootEl.querySelector('[data-role="hosts-hint"]');
    if (hintEl) GB.setHtml(hintEl, busy ? '<div class="gb-hint">Working…</div>' : (msg ? '<div class="gb-hint">' + GB.esc(msg) + '</div>' : ''));
    if (!listEl) return;
    var dis = busy ? ' disabled' : '';
    var h = '';
    if (!hosts.length) h += '<div class="gb-hint">No servers yet. Add one below.</div>';
    hosts.forEach(function (hst) {
      var scan = scans[hst] || null;
      var seen = {}, rows = '';
      (links || []).filter(function (l) { return l && l.target === hst; }).forEach(function (l) {
        if (!l.serial || (scan || []).some(function (d) { return d.serial === l.serial; })) return;
        seen[l.serial] = true;
        rows += phoneRow(hst, { serial: l.serial, localSerial: '127.0.0.1:' + l.localPort, localState: 'device' }, dis);
      });
      (scan || []).forEach(function (dev) {
        if (!dev || !dev.serial || seen[dev.serial]) return;
        seen[dev.serial] = true;
        rows += phoneRow(hst, dev, dis);
      });
      var count = Object.keys(seen).length;
      h += '<div class="gb-row gb-server-head"><div class="gb-grow"><strong data-no-i18n>' + GB.esc(displayName(hst)) + '</strong> <span class="gb-small gb-muted">(' + count + ')</span></div>';
      h += GB.deviceMenu({
        key: 'server:' + hst, label: 'More',
        items: [
          { label: 'Scan', action: 'scan', data: { target: hst }, disabled: !!dis },
          { label: 'Remove', action: 'remove', danger: true, data: { target: hst }, disabled: !!dis },
        ],
        details: [hst],
      });
      h += '</div>' + rows;
    });
    GB.setHtml(listEl, h);
  }
  function render() { renderList(); }
  function notifyPhones() {
    try { if (GB.quickConnect && GB.quickConnect.refreshSaved) GB.quickConnect.refreshSaved(); } catch (_) {}
  }
  async function refreshList() {
    var res = await GB.rpc('hosts.list', {});
    hosts = (res && res.hosts) || [];
    links = (res && res.links) || [];
    names = (res && res.names) || {};
  }
  async function scanHost(target) {
    try {
      var res = await GB.rpc('hosts.scan', { target: target }, 30000);
      scans[target] = (res && res.devices) || [];
      return (res && res.message) || 'Scanned';
    } catch (e) { return GB.errorText(e); }
  }
  async function run(fn) {
    if (busy) return;
    busy = true; render();
    try { msg = (await fn()) || ''; } catch (e) { msg = GB.errorText(e); }
    finally { busy = false; render(); notifyPhones(); }
  }
  async function firstLoad() {
    if (loaded) return;
    loaded = true;
    try { await refreshList(); } catch (e) { msg = GB.errorText(e); }
    render();
    for (var i = 0; i < hosts.length; i++) await scanHost(hosts[i]);
    render(); notifyPhones();
  }
  function setFormOpen(open) {
    formOpen = open;
    if (!rootEl) return;
    var wrap = rootEl.querySelector('[data-role="server-form-wrap"]');
    if (wrap) wrap.hidden = !open;
    var btn = rootEl.querySelector('[data-action="add-server"]');
    if (btn) { btn.setAttribute('aria-expanded', open ? 'true' : 'false'); btn.hidden = open; }
  }
  function onClick(e) {
    var btn = e.target && e.target.closest ? e.target.closest('button[data-action]') : null;
    if (!btn) return;
    var action = btn.getAttribute('data-action');
    if (action === 'add-server') { setFormOpen(!formOpen); return; }
    if (action === 'cancel-add-server') { setFormOpen(false); return; }
    if (action === 'phone-use') {
      var local = btn.getAttribute('data-local-serial') || '';
      if (local && GB.set) GB.set({ androidSerial: local });
      try { if (GB.actions && GB.actions.refreshAndroid) GB.actions.refreshAndroid(local || undefined); } catch (_) {}
      render();
      return;
    }
    if (busy) return;
    var target = btn.getAttribute('data-target');
    var serial = btn.getAttribute('data-serial');
    if (action === 'remove') {
      run(async function () {
        var res = await GB.rpc('hosts.remove', { target: target });
        delete scans[target];
        await refreshList();
        return (res && res.message) || 'Removed';
      });
    } else if (action === 'scan') {
      run(async function () { return await scanHost(target); });
    } else if (action === 'connect') {
      run(async function () {
        var res = await GB.rpc('hosts.connect', { target: target, serial: serial }, 90000);
        try { if (GB.actions && GB.actions.refreshAndroid) GB.actions.refreshAndroid(); } catch (_) {}
        await refreshList(); await scanHost(target);
        return (res && res.message) || 'Connected';
      });
    } else if (action === 'reconnect') {
      run(async function () {
        await GB.rpc('hosts.disconnect', { target: target, serial: serial }, 60000);
        var res = await GB.rpc('hosts.connect', { target: target, serial: serial }, 90000);
        try { if (GB.actions && GB.actions.refreshAndroid) GB.actions.refreshAndroid(); } catch (_) {}
        await refreshList(); await scanHost(target);
        return (res && res.message) || 'Reconnected';
      });
    } else if (action === 'disconnect') {
      run(async function () {
        var res = await GB.rpc('hosts.disconnect', { target: target, serial: serial }, 60000);
        try { if (GB.actions && GB.actions.refreshAndroid) GB.actions.refreshAndroid(); } catch (_) {}
        await refreshList(); await scanHost(target);
        return (res && res.message) || 'Disconnected';
      });
    }
  }
  function mount(container) {
    if (!container || rootEl === container) { render(); return; }
    rootEl = container;
    container.className = 'gb-card';
    container.innerHTML =
      '<div class="gb-card-head"><div class="gb-card-title">' + GB.icon('server') + GB.helpButton('servers') + '<span>Servers</span></div>' +
      '<div class="gb-card-sub">Phones attached to adb on your servers. Key login only.</div></div>' +
      '<div data-role="hosts-hint"></div><div data-role="hosts-list"></div>' +
      '<div class="gb-row"><button type="button" class="gb-btn gb-btn-primary gb-btn-sm" data-action="add-server" aria-expanded="false">' + GB.icon('server') + '<span>+ Add server</span></button></div>' +
      '<div data-role="server-form-wrap" hidden><div data-role="server-form"></div></div>';
    container.addEventListener('click', onClick);
    var formEl = container.querySelector('[data-role="server-form"]');
    if (formEl && GB.serverForm) GB.serverForm.mount(formEl, {
      buttonLabel: 'Add server',
      onCancel: function () { setFormOpen(false); },
      onSaved: async function (target) {
        setFormOpen(false);
        await refreshList(); render();
        await scanHost(target); render(); notifyPhones();
      }
    });
    var wrap = container.querySelector('[data-role="server-form-wrap"]');
    if (wrap) wrap.hidden = true;
    render(); firstLoad();
  }
  function startRestoreTimer() {
    if (restoreTimer) return;
    restoreTimer = setInterval(async function () {
      if (restoring || busy || !links.length) return;
      if (!GB.state || (GB.state.view !== 'android' && GB.state.view !== 'devices')) return;
      restoring = true;
      try {
        var res = await GB.rpc('hosts.restore', undefined, 30000);
        if (res && res.restored) GB.actions.refreshAndroid();
      } catch (_) {}
      finally { restoring = false; }
    }, 10000);
  }
  startRestoreTimer();
  GB.hostsCard = { mount: mount, mountAdmin: mount, render: render, serverSerials: serverSerials, listedLocalSerials: listedLocalSerials, closeForm: function () { setFormOpen(false); } };
})();
