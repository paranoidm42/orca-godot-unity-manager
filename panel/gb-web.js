(function () {
  'use strict';

  GB.registerView('web', {
    mount(root) {
      root.innerHTML = `
        <div class="gb-card">
          <div class="gb-card-head">
            <div class="gb-card-title">${GB.icon('globe')}${GB.helpButton('web')}<span>Web</span></div>
            <span data-role="badge" class="gb-badge gb-badge-neutral">Stopped</span>
          </div>
          <div class="gb-stack">
            <div data-role="desc" class="gb-card-sub"></div>
            <div data-role="where" class="gb-small gb-muted gb-mono" hidden></div>
            <div data-role="checking" class="gb-small gb-muted" hidden>Checking web build…</div>
            <div data-role="callouts"></div>
            <div data-role="building" class="gb-small" hidden></div>
            <div data-role="build-cancel" class="gb-row gb-wrap" hidden></div>
            <div data-role="unity-build" hidden></div>
            <div class="gb-row gb-wrap">
              <button type="button" class="gb-btn gb-btn-primary gb-btn-sm" data-action="build">
                ${GB.icon('box')}<span>Build Web</span>
              </button>
              <button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="serve">
                ${GB.icon('server')}<span>Serve locally</span>
              </button>
              <button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="stop">
                ${GB.icon('stop')}<span>Stop server</span>
              </button>
            </div>
            <div data-role="last" class="gb-small gb-muted" hidden></div>
            <div>
              <div data-role="serve-label" class="gb-small"></div>
              <a class="gb-link gb-mono" data-role="url" href="http://127.0.0.1:8060">http://127.0.0.1:8060</a>
            </div>
            <div class="gb-row gb-wrap" data-role="url-actions" hidden>
              <button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="copy-url">
                ${GB.icon('copy')}<span>Copy URL</span>
              </button>
              <button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="open-url">
                ${GB.icon('link')}<span>Open in browser</span>
              </button>
            </div>
            <div data-role="files"></div>
          </div>
        </div>
      `;

      if (GB.unityBuildCard) GB.unityBuildCard.mount(root.querySelector('[data-role="unity-build"]'), 'web');
      const card = root.querySelector('.gb-card');
      const urlAnchor = root.querySelector('[data-role="url"]');

      card.addEventListener('click', (event) => {
        const target = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
        if (!target || !card.contains(target)) return;

        const action = target.getAttribute('data-action');

        if (action === 'work-cancel') {
          if (GB.cancelWork) GB.cancelWork(target.getAttribute('data-name') || 'web.build');
        } else if (action === 'build') {
          GB.actions.webAction(() => GB.rpc('web.build', undefined, 30000));
        } else if (action === 'serve') {
          GB.actions.webAction(() => GB.rpc('web.serve', { action: 'start' }));
        } else if (action === 'stop') {
          GB.actions.webAction(() => GB.rpc('web.serve', { action: 'stop' }));
        } else if (action === 'open-requirements') {
          if (GB.shell && typeof GB.shell.openProjectSettings === 'function') GB.shell.openProjectSettings();
        } else if (action === 'copy-url') {
          const url = GB.state.web?.url || '';
          if (url) GB.actions.copyWebUrl(url);
        } else if (action === 'open-url') {
          const url = GB.state.web?.url || '';
          if (url) GB.actions.openWebUrl(url);
        }
      });

      if (urlAnchor) {
        urlAnchor.addEventListener('click', (event) => {
          event.preventDefault();
          const url = urlAnchor.getAttribute('href') || urlAnchor.textContent || '';
          if (url) GB.actions.openWebUrl(url);
        });
      }
    },

    update(state) {
      const web = state.web;
      const busy = state.busy;
      const serving = web?.serving ?? false;
      const url = web?.url ?? '';
      const building = web?.job?.running ?? false;

      const card = rootCard();
      if (!card) return;

      const badge = card.querySelector('[data-role="badge"]');
      if (badge) {
        badge.textContent = serving ? 'Serving' : 'Stopped';
        badge.className = serving ? 'gb-badge gb-badge-ok' : 'gb-badge gb-badge-neutral';
      }

      const isUnityEngine = GB.activeEngine && GB.activeEngine(state) === 'unity';
      GB.show(card.querySelector('[data-role="unity-build"]'), isUnityEngine);
      GB.show(card.querySelector('[data-action="build"]'), !isUnityEngine);
      if (isUnityEngine && GB.unityBuildCards) GB.unityBuildCards.forEach(function (c) { c.update(state); });
      const desc = card.querySelector('[data-role="desc"]');
      GB.setText(
        desc,
        isUnityEngine
          ? `Builds a WebGL build with the Unity CLI (format web) into ${web?.outputDir || 'Builds/Web'} and serves it on 127.0.0.1 only. If the WebGL module is missing, install it in Global settings.`
          : web?.runner === 'custom-web'
          ? `Runs your Custom Web build command (${web.customCommand}) in the project folder, expects the build in ${web.outputDir || 'the Web output folder'} and serves it on 127.0.0.1 only.`
          : `Imports the project, then exports it with the Godot preset "${web?.preset || '(none)'}" into ${web?.outputDir || 'the Web output folder'} and serves it on 127.0.0.1 only.`
      );

      const where = card.querySelector('[data-role="where"]');
      if (where) {
        const outputDir = web?.outputDir || '';
        GB.setText(where, outputDir ? `Output: ${outputDir}` : '');
        GB.show(where, !!outputDir);
      }

      const checking = card.querySelector('[data-role="checking"]');
      GB.show(checking, web === null);

      const callouts = card.querySelector('[data-role="callouts"]');
      const calloutHtml = [];
      if (web !== null && !web.projectRoot && !isUnityEngine) {
        calloutHtml.push(
          `<div class="gb-callout gb-callout-warning">` +
            `<div class="gb-callout-title">No Godot project</div>` +
            `<div class="gb-callout-body">Open a Godot project first.</div>` +
          `</div>`
        );
      }
      if (web !== null && web.runner !== 'custom-web' && web.presetFound === false) {
        if (!web.preset) {
          calloutHtml.push(
            `<div class="gb-callout gb-callout-warning">` +
              `<div class="gb-callout-title">No Web export preset found</div>` +
              `<div class="gb-callout-body">Create one in Godot (Project &gt; Export &gt; Add &gt; Web) or set the preset in the Project tab.</div>` +
            `</div>`
          );
        } else {
          const presetNames = web.presetNames || [];
          const found = presetNames.length
            ? ` (found: ${presetNames.map((name) => GB.esc(name)).join(', ')})`
            : '';
          calloutHtml.push(
            `<div class="gb-callout gb-callout-warning">` +
              `<div class="gb-callout-title">Web export preset missing</div>` +
              `<div class="gb-callout-body">` +
                `export_presets.cfg has no preset named "${GB.esc(web.preset)}"${found}. ` +
                `In Godot open Project &gt; Export, press Add... &gt; Web and name it "${GB.esc(web.preset)}", or change the Web export preset in the Project tab.` +
              `</div>` +
            `</div>`
          );
        }
      }
      if (web !== null && web.templatesMissing === true) {
        calloutHtml.push(
          `<div class="gb-callout gb-callout-warning">` +
            `<div class="gb-callout-title">Godot web export templates missing</div>` +
            `<div class="gb-callout-body">Install the Web export templates in the Project tab under This project needs, then press Build Web. <button type="button" class="gb-btn gb-btn-ghost gb-btn-sm" data-action="open-requirements">Open Requirements</button></div>` +
          `</div>`
        );
      }
      if (web !== null && web.projectRoot && !building && !web.built) {
        calloutHtml.push(
          `<div class="gb-callout gb-callout-warning">` +
            `<div class="gb-callout-title">Build Web first</div>` +
            `<div class="gb-callout-body">No web build in ${GB.esc(web.outputDir)} yet. Press Build Web.</div>` +
          `</div>`
        );
      }
      GB.setHtml(callouts, calloutHtml.join(''));

      const buildingNode = card.querySelector('[data-role="building"]');
      if (building) {
        GB.setText(
          buildingNode,
          `Building… (${GBLogic.formatElapsed(Date.now() - web.job.startedAt)})`
        );
        GB.show(buildingNode, true);
      } else {
        GB.show(buildingNode, false);
      }

      const buildCancel = card.querySelector('[data-role="build-cancel"]');
      if (buildCancel) {
        GB.setHtml(buildCancel, building && GB.workCancelHtml ? GB.workCancelHtml('web.build') : '');
        GB.show(buildCancel, !!building);
      }

      GB.setDisabled(card.querySelector('[data-action="build"]'), busy || building || !web?.projectRoot);
      GB.setDisabled(card.querySelector('[data-action="serve"]'), busy || !web?.built || serving);
      GB.setDisabled(card.querySelector('[data-action="stop"]'), busy || !serving);

      const job = web?.job;
      const lastNode = card.querySelector('[data-role="last"]');
      if (!building && job && !job.running) {
        GB.setText(lastNode, `Last build: ${job.message}`);
        GB.show(lastNode, true);
      } else {
        GB.show(lastNode, false);
      }

      const serveLabel = card.querySelector('[data-role="serve-label"]');
      GB.setText(serveLabel, serving ? 'Serving at:' : 'Server stopped. Will serve at (first free port):');

      const urlAnchor = card.querySelector('[data-role="url"]');
      if (urlAnchor) {
        const urlValue = serving && url ? url : 'http://127.0.0.1:8060';
        urlAnchor.setAttribute('href', urlValue);
        GB.setText(urlAnchor, urlValue);
      }

      const urlActions = card.querySelector('[data-role="url-actions"]');
      GB.show(urlActions, serving && !!url);

      const files = card.querySelector('[data-role="files"]');
      if (web?.files?.length) {
        const fileHtml = web.files
          .map((file) => {
            const size = GBLogic.formatBytes(file.size);
            const built = new Date(file.modified).toLocaleString();
            return (
              `<div class="gb-file">` +
                `<span class="gb-kv-key gb-mono">${GB.esc(file.name)}</span>` +
                `<span class="gb-kv-val">${GB.esc(size)}, built ${GB.esc(built)}</span>` +
              `</div>`
            );
          })
          .join('');
        GB.setHtml(
          files,
          `<div class="gb-section-title">Last build</div><div class="gb-file-list">${fileHtml}</div>`
        );
      } else {
        GB.setHtml(files, '');
      }

      function rootCard() {
        return document.querySelector('#gb-view-web .gb-card') || null;
      }
    }
  });
})();
