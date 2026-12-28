(function () {
  'use strict';
  let viewRoot = null;
  function setWrapOpen(root, selector, open) {
    const wrap = GB.q(root, selector);
    if (wrap) wrap.hidden = !open;
    const btn = GB.q(root, '[data-action="add-phone"]');
    if (btn) { btn.hidden = open; btn.setAttribute('aria-expanded', open ? 'true' : 'false'); }
    return open;
  }
  function mount(root) {
    viewRoot = root;
    root.innerHTML = `
      <div class="gb-stack">
        <div class="gb-row gb-row-between">
          <button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="back">← Back</button>
          <div class="gb-card-title">${GB.icon('server')}${GB.helpButton('devices')}<span>Devices</span></div>
        </div>
        <div class="gb-card">
          <div class="gb-card-head">
            <div class="gb-card-title">${GB.icon('link')}${GB.helpButton('phones')}<span>Phones</span></div>
            <button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="refresh">${GB.icon('refresh')}<span>Refresh</span></button>
          </div>
          <div data-role="phones"></div>
          <div class="gb-row"><button type="button" class="gb-btn gb-btn-primary gb-btn-sm" data-action="add-phone" aria-expanded="false">${GB.icon('link')}<span>+ Add phone</span></button></div>
          <div data-role="add-phone-wrap" hidden>
            <div data-role="quick"></div>
          </div>
        </div>
        <div data-role="hosts"></div>
      </div>
    `;
    GB.hostsCard.mount(GB.q(root, '[data-role="hosts"]'));
    GB.quickConnect.mount(GB.q(root, '[data-role="quick"]'));
    if (GB.quickConnect.mountSaved) GB.quickConnect.mountSaved(GB.q(root, '[data-role="phones"]'));
    const wrap = GB.q(root, '[data-role="add-phone-wrap"]');
    if (wrap) wrap.hidden = true;
    GB.openAddPhoneForm = function (open) { setWrapOpen(root, '[data-role="add-phone-wrap"]', open !== false); };

    root.addEventListener('click', (event) => {
      const el = event.target instanceof Element ? event.target.closest('[data-action]') : null;
      if (!el || !root.contains(el)) return;
      const action = el.getAttribute('data-action');
      if (action === 'back') {
        if (GB.shell && typeof GB.shell.goBack === 'function') GB.shell.goBack();
      } else if (action === 'refresh') {
        GB.actions.refreshAndroid();
        if (GB.quickConnect.refreshSaved) GB.quickConnect.refreshSaved();
      } else if (action === 'add-phone') {
        const w = GB.q(root, '[data-role="add-phone-wrap"]');
        const open = w ? w.hidden : false;
        setWrapOpen(root, '[data-role="add-phone-wrap"]', open);
        el.setAttribute('aria-expanded', open ? 'true' : 'false');
      } else if (action === 'cancel-add-phone') {
        setWrapOpen(root, '[data-role="add-phone-wrap"]', false);
        const btn = GB.q(root, '[data-action="add-phone"]');
        if (btn) btn.setAttribute('aria-expanded', 'false');
      }
    });
    root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      setWrapOpen(root, '[data-role="add-phone-wrap"]', false);
      if (GB.hostsCard.closeForm) GB.hostsCard.closeForm();
    });
  }
  function update(state) {
    const root = viewRoot;
    if (!root) return;
    if (state && state.view && state.view !== 'devices' && GB.quickConnect && GB.quickConnect.closePairSteps) GB.quickConnect.closePairSteps();
    if (GB.quickConnect) {
      if (GB.quickConnect.render) GB.quickConnect.render();
      if (GB.quickConnect.renderSaved) GB.quickConnect.renderSaved();
    }
    if (GB.hostsCard && GB.hostsCard.render) GB.hostsCard.render();
  }
  GB.registerView('devices', { mount, update });
})();
