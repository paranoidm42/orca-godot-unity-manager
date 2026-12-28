(function () {
  'use strict';
  // Shared "add server" form: server, port, key, jump. On success saves via hosts.add.
  // opts: { buttonLabel, serverPlaceholder, onSaved(target), onBusyChange(busy) }
  function mount(el, opts) {
    if (!el || el._gbServerForm) return el._gbServerForm;
    opts = opts || {};
    var values = { server: '', port: '', key: '', jump: '' };
    var busy = false, message = '';
    function harvest() {
      if (!el.querySelectorAll) return;
      try {
        el.querySelectorAll('input[aria-label]').forEach(function (inp) {
          var label = inp.getAttribute ? inp.getAttribute('aria-label') : '';
          if (!inp.value) return;
          if (label === 'Server') values.server = inp.value;
          else if (label === 'SSH port') values.port = inp.value;
          else if (label === 'SSH key') values.key = inp.value;
          else if (label === 'Jump host') values.jump = inp.value;
        });
      } catch (_) {}
    }
    function render() {
      harvest();
      var dis = busy ? ' disabled' : '';
      var h = '<div class="gb-stack"><div class="gb-row"><input class="gb-input gb-mono gb-grow" aria-label="Server" placeholder="' + GB.esc(opts.serverPlaceholder || 'user@192.168.1.10') + '" value="' + GB.esc(values.server) + '"' + dis + '>';
      h += '<button class="gb-btn gb-btn-sm gb-btn-primary" data-action="server-add"' + dis + '>' + GB.icon('link') + ' ' + GB.esc(opts.buttonLabel || 'Save') + '</button>';
      if (opts.onCancel) h += '<button type="button" class="gb-btn gb-btn-sm gb-btn-ghost" data-action="cancel-add-server">Cancel</button>';
      h += '</div>';
      h += '<div class="gb-row"><input class="gb-input gb-mono" aria-label="SSH port" placeholder="Port (22)" inputmode="numeric" style="max-width:96px" value="' + GB.esc(values.port) + '"' + dis + '><input class="gb-input gb-mono gb-grow" aria-label="SSH key" placeholder="Key file (optional): ~/.ssh/id_ed25519" value="' + GB.esc(values.key) + '"' + dis + '></div>';
      h += '<div class="gb-row"><input class="gb-input gb-mono gb-grow" aria-label="Jump host" placeholder="Jump host (optional): user@bastion" value="' + GB.esc(values.jump) + '"' + dis + '></div>';
      h += '</div>';
      if (message) h += '<div class="gb-hint">' + (busy ? 'Working…' : GB.esc(message)) + '</div>';
      GB.setHtml(el, h);
    }
    function setBusy(v) { busy = v; if (opts.onBusyChange) opts.onBusyChange(v); render(); }
    async function submit() {
      if (busy) return;
      var val = values.server.trim();
      if (!val) { message = 'Type the server in the first box (user@host). Port, key and jump host are optional.'; render(); return; }
      if (values.key.trim() && values.key.indexOf('@') > -1 && !/[\\/]/.test(values.key)) { message = 'The key box wants a key file path, not user@host.'; render(); return; }
      setBusy(true);
      try {
        // Checked before saving, so a wrong address or key shows up here and not later.
        var conn = await GB.rpc('server.connect', { host: val, port: values.port.trim(), key: values.key.trim(), jump: values.jump.trim() }, 60000);
        if (!conn || !conn.ok) { message = (conn && conn.message) || 'Connection failed'; setBusy(false); return; }
        val = conn.target || val;
        var res = await GB.rpc('hosts.add', { target: val });
        if (res && res.ok === false) { message = res.message || 'Could not add server'; setBusy(false); return; }
        values = { server: '', port: '', key: '', jump: '' };
        message = (res && res.message) || 'Added';
        setBusy(false);
        if (opts.onSaved) await opts.onSaved(val);
      } catch (e) {
        message = GB.errorText(e);
        setBusy(false);
      }
    }
    el.addEventListener('input', function (e) {
      var label = e.target && e.target.getAttribute ? e.target.getAttribute('aria-label') : '';
      if (label === 'Server') values.server = e.target.value;
      else if (label === 'SSH port') values.port = e.target.value;
      else if (label === 'SSH key') values.key = e.target.value;
      else if (label === 'Jump host') values.jump = e.target.value;
    });
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target && e.target.getAttribute && e.target.getAttribute('aria-label') === 'Server') {
        e.preventDefault();
        submit();
      }
    });
    el.addEventListener('click', function (e) {
      var cancelBtn = e.target && e.target.closest ? e.target.closest('button[data-action="cancel-add-server"]') : null;
      if (cancelBtn && opts.onCancel) { opts.onCancel(); return; }
      var btn = e.target && e.target.closest ? e.target.closest('button[data-action="server-add"]') : null;
      if (btn) submit();
    });
    var api = { render: render, submit: submit, values: function () { return values; }, setBusy: setBusy };
    el._gbServerForm = api;
    render();
    return api;
  }
  GB.serverForm = { mount: mount };
})();
