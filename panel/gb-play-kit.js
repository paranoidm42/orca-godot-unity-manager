(function () {
  'use strict';

  // Engine-neutral Play-view building blocks shared by the Godot and Unity views.
  function esc(v) { return GB.esc(v == null ? '' : String(v)); }
  function iconOf(name) { return name && GB.icon ? GB.icon(name) : ''; }

  function segButton(seg, selected, fallbackAction) {
    const on = seg.value === selected;
    const action = seg.action || fallbackAction || 'play-segment';
    return '<button type="button" class="gb-btn gb-seg-btn' + (on ? ' is-active' : '') + '" data-action="' + esc(action) + '" data-value="' + esc(seg.value) + '" aria-pressed="' + on + '">' + esc(seg.label) + '</button>';
  }

  // opts: { playAction, playLabel, restartAction, stopAction, editorAction, editorLabel, editorIcon, editorTitle,
  //         segments:[{value,label,action}], segmentAction, selected, switchHtml, statusRole, statusText }
  function runCard(opts) {
    opts = opts || {};
    const segments = Array.isArray(opts.segments) ? opts.segments : [];
    let h = '<section class="gb-card gb-play-card"><div class="gb-actionbar">';
    h += '<button type="button" class="gb-btn gb-btn-primary gb-play-big" data-action="' + esc(opts.playAction || 'play') + '">' + iconOf('play') + '<span>' + esc(opts.playLabel || 'Play') + '</span></button>';
    if (opts.restartAction) h += '<button type="button" class="gb-btn gb-btn-ghost gb-btn-icon gb-play-icon" data-action="' + esc(opts.restartAction) + '" title="Restart" aria-label="Restart">' + iconOf('refresh') + '</button>';
    if (opts.stopAction) h += '<button type="button" class="gb-btn gb-btn-ghost gb-btn-icon gb-play-icon" data-action="' + esc(opts.stopAction) + '" title="Stop" aria-label="Stop">' + iconOf('stop') + '</button>';
    if (opts.editorAction) h += '<button type="button" class="gb-btn gb-btn-ghost gb-play-editor" data-action="' + esc(opts.editorAction) + '" title="' + esc(opts.editorTitle || 'Open editor') + '" aria-label="' + esc(opts.editorTitle || 'Open editor') + '">' + iconOf(opts.editorIcon || 'gear') + '<span>' + esc(opts.editorLabel || 'Editor') + '</span></button>';
    h += '</div>';
    if (segments.length) h += '<div class="gb-seg" role="group" aria-label="Play mode">' + segments.map((s) => segButton(s, opts.selected, opts.segmentAction)).join('') + '</div>';
    if (opts.switchHtml) h += opts.switchHtml;
    if (opts.statusRole) h += '<div class="gb-small gb-muted gb-play-status" data-role="' + esc(opts.statusRole) + '">' + esc(opts.statusText || '') + '</div>';
    return h + '</section>';
  }

  // opts: { name, hint, icon, body, extra } -- body is the (already built) old tool content.
  function toolRow(opts) {
    opts = opts || {};
    let h = '<details class="gb-tool"' + (opts.open ? ' open' : '') + '><summary>' + iconOf(opts.icon)
      + (opts.extra || '')
      + '<span class="gb-tool-name">' + esc(opts.name) + '</span>'
      + (opts.hint ? '<span class="gb-tool-hint gb-small gb-muted">' + esc(opts.hint) + '</span>' : '')
      + '</summary>';
    if (opts.body) h += '<div class="gb-tool-body">' + opts.body + '</div>';
    return h + '</details>';
  }

  function toolsCard(rowsHtml) {
    return '<section class="gb-card gb-tools-card">' + (rowsHtml || '') + '</section>';
  }

  GB.playKit = { runCard, toolRow, toolsCard };
})();
