(function () {
  'use strict';
  var el = null;
  var savedEl = null, savedPhones = [], savedMsg = '', savedBusy = false;
  var pairStepsId = '', pairStepCode = '', pairTimer = null, pairBusy = false;
  var connectValue = '', pairValue = '', codeValue = '', msg = '', busy = false, pairOpen = false, showConnect = false;

  function selectedSerial() { return (GB.state && GB.state.androidSerial) ? GB.state.androidSerial : ''; }
  function isWireless(serial) { return !serial || serial.indexOf(':') > -1 || serial.indexOf('._adb-tls') > -1; }

  function harvest() {
    if (!el || !el.querySelectorAll) return;
    try {
      el.querySelectorAll('input[aria-label]').forEach(function (inp) {
        var label = inp.getAttribute ? inp.getAttribute('aria-label') : '';
        if (!inp.value) return;
        if (label === 'Wireless address') connectValue = inp.value;
        else if (label === 'Pairing address') pairValue = inp.value;
        else if (label === 'Pairing code') codeValue = inp.value;
      });
    } catch (_) {}
  }
  function render() {
    if (!el) return;
    harvest();
    var serial = selectedSerial();
    var wireless = isWireless(serial);
    var dis = busy ? ' disabled' : '';
    var h = '<div class="gb-card-title">' + GB.icon('link') + GB.helpButton('add-phone') + '<span> Add a phone</span></div>';
    h += '<div class="gb-card-sub">Use a phone over Wi-Fi: switch a USB phone with one click, or type the IP:port from its Wireless debugging screen.</div>';
    h += '<div class="gb-row gb-wrap"><button class="gb-btn gb-btn-sm gb-btn-primary" data-action="go-wireless"' + (dis || (wireless ? ' disabled' : '')) + '>' + GB.icon('link') + ' USB \u2192 Wi-Fi</button>';
    h += '<span class="gb-small gb-muted">' + GB.esc(wireless ? (serial ? 'Selected device is already wireless.' : 'Select a USB device above.') : serial) + '</span></div>';
    h += '<details' + (pairOpen ? ' open' : '') + '><summary class="gb-small">Phone not in the list?</summary>';
    h += '<div class="gb-row gb-wrap"><input class="gb-input gb-mono gb-grow" aria-label="Pairing address" placeholder="192.168.1.50:37123" value="' + GB.esc(pairValue) + '"' + dis + '>';
    h += '<input class="gb-input gb-mono" aria-label="Pairing code" placeholder="6-digit code" inputmode="numeric" maxlength="14" style="max-width:130px" value="' + GB.esc(codeValue) + '"' + dis + '>';
    h += '<button class="gb-btn gb-btn-sm gb-btn-ghost" data-action="pair"' + dis + '>' + GB.icon('link') + ' Pair</button></div>';
    h += '<div class="gb-small gb-muted">After pairing, the connection port is found automatically and the phone connects.</div>';
    if (showConnect) {
      h += '<div class="gb-row"><input class="gb-input gb-mono gb-grow" aria-label="Wireless address" placeholder="192.168.1.50:37123" value="' + GB.esc(connectValue) + '"' + dis + '>';
      h += '<button class="gb-btn gb-btn-sm gb-btn-success" data-action="connect"' + dis + '>' + GB.icon('link') + ' Connect</button></div>';
    } else {
      h += '<details><summary class="gb-small">Already paired? Connect by address</summary><div class="gb-row"><input class="gb-input gb-mono gb-grow" aria-label="Wireless address" placeholder="192.168.1.50:37123" value="' + GB.esc(connectValue) + '"' + dis + '>';
      h += '<button class="gb-btn gb-btn-sm gb-btn-success" data-action="connect"' + dis + '>' + GB.icon('link') + ' Connect</button></div></details>';
    }
    h += '</details><div class="gb-row"><button type="button" class="gb-btn gb-btn-sm gb-btn-ghost" data-action="cancel-add-phone">Cancel</button></div>';
    h += '<div class="gb-hint">' + (busy ? 'Working\u2026' : GB.esc(msg).replace(/&gt;/g, '>')) + '</div>';
    GB.setHtml(el, h);
  }

  async function run(fn) {
    if (busy) return;
    busy = true;
    render();
    try {
      var res = await fn();
      msg = (res && res.message) || 'Done';
      if (res && res.ok !== false) {
        var serial = res.serial || '';
        try {
          if (serial && GB.set) GB.set({ androidSerial: serial });
          if (GB.actions && GB.actions.refreshAndroid) GB.actions.refreshAndroid(serial || undefined);
        } catch (_) {}
      }
    } catch (e) { msg = GB.errorText(e); }
    finally { busy = false; render(); refreshSaved(); }
  }

  function kindLabel(p) {
    if (p.kind === 'usb') return 'USB';
    if (p.kind === 'emulator') return 'Emulator';
    if (p.kind === 'server') return 'Server';
    return 'Wi-Fi';
  }
  function visiblePhones() {
    var serverSerials = {}, listedLocal = {};
    try { if (GB.hostsCard && GB.hostsCard.serverSerials) serverSerials = GB.hostsCard.serverSerials() || {}; } catch (_) {}
    try { if (GB.hostsCard && GB.hostsCard.listedLocalSerials) listedLocal = GB.hostsCard.listedLocalSerials() || {}; } catch (_) {}
    var seen = {}, out = [];
    (savedPhones || []).forEach(function (p) {
      if (!p) return;
      var key = p.id || p.serial || p.address;
      if (!key || seen[key]) return;
      seen[key] = true;
      if (p.id && serverSerials[p.id]) return;
      if (p.serial && serverSerials[p.serial] && p.kind !== 'server') return;
      if (p.kind === 'server' && (listedLocal[p.serial] || listedLocal[p.address])) return;
      out.push(p);
    });
    return out;
  }

  function harvestPairCode() {
    if (!savedEl || !savedEl.querySelectorAll) return;
    try { savedEl.querySelectorAll('input[aria-label]').forEach(function (inp) {
      if ((inp.getAttribute ? inp.getAttribute('aria-label') : '') === 'Pairing code for phone') pairStepCode = inp.value || '';
    }); } catch (_) {}
  }
  function stopPairPolling() { if (pairTimer) { clearInterval(pairTimer); pairTimer = null; } }
  function closePairSteps() { pairStepsId = ''; pairStepCode = ''; stopPairPolling(); }
  function startPairPolling() {
    stopPairPolling();
    pairTimer = setInterval(function () {
      if (!pairStepsId) { stopPairPolling(); return; }
      if (GB.state && GB.state.view && GB.state.view !== 'devices') { closePairSteps(); return; }
      refreshSaved();
    }, 2000);
  }
  function pairStepsHtml(p) {
    var step1 = '<div class="gb-small">1. On the phone open Developer options > Wireless debugging > Pair device with pairing code.</div>';
    if (!p.pairing) return '<div class="gb-pair-steps">' + step1 + '<div class="gb-small gb-muted">Waiting for the phone…</div><div class="gb-row"><button type="button" class="gb-btn gb-btn-sm gb-btn-ghost" data-action="phone-pair-close">Close</button></div></div>';
    var dis = pairBusy ? ' disabled' : '';
    return '<div class="gb-pair-steps">' + step1
      + '<div class="gb-row gb-wrap"><input class="gb-input gb-mono" aria-label="Pairing code for phone" placeholder="6-digit code" inputmode="numeric" maxlength="14" style="max-width:130px" value="' + GB.esc(pairStepCode) + '"' + dis + '>'
      + '<button type="button" class="gb-btn gb-btn-sm gb-btn-primary" data-action="phone-pair-confirm" data-id="' + GB.esc(p.id || '') + '"' + dis + '>Pair</button>'
      + '<button type="button" class="gb-btn gb-btn-sm gb-btn-ghost" data-action="phone-pair-close">Close</button></div></div>';
  }
  function renderSaved() {
    if (!savedEl) return;
    harvestPairCode();
    if (GB.state && GB.state.view && GB.state.view !== 'devices' && pairStepsId) closePairSteps();
    var serial = selectedSerial();
    var phones = visiblePhones();
    var dis = savedBusy ? ' disabled' : '';
    var h = '';
    if (!phones.length) h += '<div class="gb-card-sub">No phones found yet. Connect a phone by USB or Wi-Fi, or add one below.</div>';
    phones.forEach(function (p) {
      var targetSerial = p.serial || p.address || '';
      var selected = serial && (serial === targetSerial || serial === p.address);
      var stateText = p.state || (p.connected ? 'connected' : 'saved');
      var connected = p.connected || stateText === 'connected';
      var isSaved = p.saved === true || stateText === 'saved';
      var actionBtn = '';
      if (selected) actionBtn = '<span class="gb-badge gb-badge-ok">In use</span>';
      else if (connected) actionBtn = '<button class="gb-btn gb-btn-sm gb-btn-success" data-action="phone-use" data-serial="' + GB.esc(targetSerial) + '"' + dis + '>Use</button>';
      else if (stateText === 'unpaired') actionBtn = '<button class="gb-btn gb-btn-sm gb-btn-primary" data-action="phone-pair" data-id="' + GB.esc(p.id || '') + '"' + dis + '>Pair</button>';
      else if (stateText === 'unauthorized') actionBtn = '';
      else if (stateText === 'offline' && p.kind !== 'wifi') actionBtn = '';
      else if (stateText === 'offline') actionBtn = '<button class="gb-btn gb-btn-sm gb-btn-success" data-action="phone-connect" data-address="' + GB.esc(p.address || targetSerial) + '" data-serial="' + GB.esc(targetSerial) + '" data-state="offline" data-id="' + GB.esc(p.id || '') + '"' + dis + '>Reconnect</button>';
      else actionBtn = '<button class="gb-btn gb-btn-sm gb-btn-success" data-action="phone-connect" data-address="' + GB.esc(p.address || targetSerial) + '" data-serial="' + GB.esc(targetSerial) + '" data-state="' + GB.esc(stateText) + '" data-id="' + GB.esc(p.id || '') + '"' + dis + '>Connect</button>';
      h += '<div class="gb-row gb-wrap gb-row-between gb-phone-row"><span><span class="gb-badge ' + (connected ? 'gb-badge-ok' : 'gb-badge-neutral') + '">' + GB.esc(stateText) + '</span> '
        + '<span data-no-i18n>' + GB.esc(p.name || p.address || p.serial) + '</span> <span class="gb-small gb-muted">' + GB.esc(kindLabel(p)) + '</span> <span class="gb-mono gb-small gb-muted">' + GB.esc(stateText === 'unpaired' ? hostPart(p.address || p.serial || '') : (p.address || p.serial || '')) + '</span>'
        + (stateText === 'unauthorized' ? ' <span class="gb-small">Unlock the phone and accept the USB debugging question</span>' : '')
        + '</span>'
        + '<span class="gb-row">' + actionBtn
        + (isSaved ? '<button class="gb-btn gb-btn-sm gb-btn-ghost" data-action="phone-forget" data-address="' + GB.esc(p.address || targetSerial) + '"' + dis + '>Forget</button>' : '')
        + '</span></div>';
      if (pairStepsId && p.id === pairStepsId) h += pairStepsHtml(p);
    });
    if (savedMsg) h += '<div class="gb-hint">' + GB.esc(savedMsg) + '</div>';
    GB.setHtml(savedEl, h);
  }

  async function refreshSaved() {
    try {
      var res = await GB.rpc('phones.list', {}, 30000);
      savedPhones = (res && res.phones) || [];
    } catch (_) { savedPhones = []; }
    // The 2 s refresh must not take the focus away while the code is being typed.
    var active = document.activeElement;
    if (!pairBusy && pairStepsId && active && active.tagName === 'INPUT' && savedEl && savedEl.contains(active) && savedPhones.some(function (p) { return p.id === pairStepsId && p.pairing; })) return;
    renderSaved();
  }

  function hostPart(address) {
    var a = String(address || '');
    var m = a.match(/^(.+):\d+$/);
    return m ? m[1] : a;
  }
  async function runSaved(fn, phone) {
    if (savedBusy) return;
    savedBusy = true; renderSaved();
    try {
      var res = await fn();
      savedMsg = (res && res.message) || 'Done';
      if (res && res.ok === false && phone && phone.state === 'nearby') {
        pairValue = hostPart(phone.address || phone.serial || '');
        pairOpen = true;
        msg = 'This phone is not paired with this computer yet. On the phone: Wireless debugging > Pair device with pairing code.';
        render();
        try { if (GB.openAddPhoneForm) GB.openAddPhoneForm(true); } catch (_) {}
      }
      if (res && res.serial && GB.set) GB.set({ androidSerial: res.serial });
      if (GB.actions && GB.actions.refreshAndroid) GB.actions.refreshAndroid(res && res.serial ? res.serial : undefined);
    } catch (e) { savedMsg = GB.errorText(e); }
    finally { savedBusy = false; await refreshSaved(); }
  }


  async function runPair(id) {
    var code = (pairStepCode || '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(code)) { savedMsg = 'Type the 6-digit pairing code.'; renderSaved(); return; }
    pairBusy = true; renderSaved();
    try {
      var res = await GB.rpc('phones.pair', { id: id, code: code }, 60000);
      if (res && res.ok === false) { savedMsg = (res && res.message) || 'Pairing failed.'; }
      else {
        var serial = (res && res.serial) || '';
        if (serial && GB.set) GB.set({ androidSerial: serial });
        savedMsg = 'Paired and connected.';
        closePairSteps();
        try { if (GB.actions && GB.actions.refreshAndroid) GB.actions.refreshAndroid(serial || undefined); } catch (_) {}
      }
    } catch (e) { savedMsg = GB.errorText(e); }
    finally { pairBusy = false; await refreshSaved(); if (pairStepsId) renderSaved(); }
  }
  function onSavedClick(e) {
    var btn = e.target && e.target.closest ? e.target.closest('button[data-action]') : null;
    if (!btn || savedBusy) return;
    var action = btn.getAttribute('data-action');
    var address = btn.getAttribute('data-address') || '';
    var serial = btn.getAttribute('data-serial') || '';
    if (action === 'phone-use') {
      if (serial && GB.set) GB.set({ androidSerial: serial });
      try { if (GB.actions && GB.actions.refreshAndroid) GB.actions.refreshAndroid(serial || undefined); } catch (_) {}
      renderSaved();
    }
    else if (action === 'phone-pair') { pairStepsId = btn.getAttribute('data-id') || ''; pairStepCode = ''; savedMsg = ''; startPairPolling(); renderSaved(); }
    else if (action === 'phone-pair-close') { closePairSteps(); renderSaved(); }
    else if (action === 'phone-pair-confirm') runPair(btn.getAttribute('data-id') || pairStepsId);
    else if (action === 'phone-connect' || action === 'saved-connect') { var pid = btn.getAttribute('data-id') || ''; runSaved(function () { return GB.rpc('phones.connect', pid ? { id: pid, address: address } : { address: address }, 60000); }, { state: btn.getAttribute('data-state') || '', address: address, serial: serial }); }
    else if (action === 'phone-forget' || action === 'saved-forget') runSaved(function () { return GB.rpc('phones.forget', { address: address }, 30000); });
  }

  function mountSaved(container) {
    savedEl = container;
    container.addEventListener('click', onSavedClick);
    container.addEventListener('input', function (e) { if (e.target && e.target.getAttribute && e.target.getAttribute('aria-label') === 'Pairing code for phone') pairStepCode = e.target.value; });
    renderSaved();
    refreshSaved();
  }

  function onClick(e) {
    var btn = e.target && e.target.closest ? e.target.closest('button[data-action]') : null;
    if (!btn || busy) return;
    var action = btn.getAttribute('data-action');
    if (action === 'cancel-add-phone') { try { if (GB.openAddPhoneForm) GB.openAddPhoneForm(false); } catch (_) {} return; }
    if (action === 'go-wireless') {
      var serial = selectedSerial();
      if (isWireless(serial)) { msg = serial ? 'Selected device is already wireless.' : 'Select a USB device first.'; render(); return; }
      run(function () { return GB.rpc('android.goWireless', { serial: serial }, 60000); });
    } else if (action === 'connect') {
      var address = connectValue.trim();
      if (!address) { msg = 'Type the device IP:port first.'; render(); return; }
      run(function () { return GB.rpc('android.connect', { address: address }, 60000); });
    } else if (action === 'pair') {
      var pairAddress = pairValue.trim();
      var code = codeValue.replace(/\s+/g, '');
      if (!pairAddress) { msg = 'Type the pairing IP:port first.'; render(); return; }
      if (!/^\d{6}$/.test(code)) { msg = 'Type the 6-digit pairing code.'; render(); return; }
      run(async function () { var res = await GB.rpc('android.pair', { address: pairAddress, code: code }, 60000); if (res && res.ok === false) showConnect = true; return res; });
    }
  }

  function mount(container) {
    el = container;
    container.className = 'gb-card';
    container.addEventListener('input', function (e) {
      var label = e.target && e.target.getAttribute ? e.target.getAttribute('aria-label') : '';
      if (label === 'Wireless address') connectValue = e.target.value;
      else if (label === 'Pairing address') pairValue = e.target.value;
      else if (label === 'Pairing code') codeValue = e.target.value;
    });
    container.addEventListener('click', onClick);
    container.addEventListener('toggle', function (e) { if (e.target && e.target.querySelector && e.target.querySelector('input[aria-label="Pairing address"]')) pairOpen = !!e.target.open; }, true);
    render();
  }
  // Rebuilding the card drops input focus, so state updates wait while the user types.
  function update() {
    var active = document.activeElement;
    if (el && active && active.tagName === 'INPUT' && el.contains(active)) return;
    render();
  }
  GB.quickConnect = { mount: mount, render: update, mountSaved: mountSaved, refreshSaved: refreshSaved, renderSaved: renderSaved, stopPairPolling: stopPairPolling, closePairSteps: closePairSteps };
})();
