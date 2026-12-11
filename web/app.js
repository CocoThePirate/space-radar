import { CATS, renderRadial } from './radial.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const TOKEN = document.querySelector('meta[name="sr-token"]')?.getAttribute('content') ?? '';
const MAX_BARS = 28;
const CAT_NAME = { safe: 'Safe to Clean', review: 'Review First', keep: 'Keep / Protected', unknown: 'Unclassified' };
const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

function fmt(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : v >= 100 ? 0 : 1)} ${UNITS[i]}`;
}

function ago(ms) {
  if (!ms) return 'unknown';
  const d = Math.floor((Date.now() - ms) / 86400000);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 60) return `${d} days ago`;
  if (d < 730) return `${Math.floor(d / 30)} months ago`;
  return `${Math.floor(d / 365)} years ago`;
}

/** Tiny DOM builder. Text is always set via textContent, so file names can't inject HTML. */
function h(tag, attrs = {}, ...children) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return n;
}

function lockIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'lock-ico');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', 'M4 7V5a4 4 0 1 1 8 0v2h1v8H3V7h1zm2 0h4V5a2 2 0 1 0-4 0v2z');
  svg.appendChild(p);
  return svg;
}

function pill(cat, text) {
  return h('span', { class: 'pill' }, h('span', { class: `dot dot-${cat}` }), text ?? CAT_NAME[cat]);
}

function dominantCat(node) {
  const b = node.breakdown || {};
  return CATS.reduce((best, c) => ((b[c] || 0) > (b[best] || 0) ? c : best), 'unknown');
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const state = {
  data: null,
  byId: new Map(),
  parent: new Map(),
  stack: [], // ids from root to current folder
  selectedId: null,
  filterSafe: false,
  scale: 'linear',
  view: 'chart',
  tab: 'safe',
  pending: null,
  busy: false,
  hotId: null,
};

function index(root) {
  state.byId.clear();
  state.parent.clear();
  const walk = (n, p) => {
    state.byId.set(n.id, n);
    if (p) state.parent.set(n.id, p);
    for (const c of n.children ?? []) walk(c, n);
  };
  walk(root, null);
}

const current = () => state.byId.get(state.stack[state.stack.length - 1]) ?? state.data.root;
const isDrillable = (n) => n.kind === 'dir' && (n.children?.length ?? 0) > 0;

function chainTo(id) {
  const chain = [];
  let n = state.byId.get(id);
  while (n) {
    chain.unshift(n.id);
    n = state.parent.get(n.id);
  }
  return chain;
}

async function load() {
  const res = await fetch('/api/tree', { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Failed to load scan (${res.status})`);
  state.data = await res.json();
  index(state.data.root);
  // keep the user where they were, as far as the folders still exist
  const kept = [];
  for (const id of state.stack) {
    if (!state.byId.has(id)) break;
    kept.push(id);
  }
  state.stack = kept.length ? kept : [state.data.root.id];
  if (state.selectedId && !state.byId.has(state.selectedId)) state.selectedId = null;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function renderHeader() {
  const { meta, summary } = state.data;
  $('demo-badge').hidden = !meta.demo;
  const parts = [
    h('code', {}, meta.scanRoot),
    ` · ${summary.files.toLocaleString()} files · ${summary.dirs.toLocaleString()} folders · ${(summary.durationMs / 1000).toFixed(1)}s`,
  ];
  if (summary.errors) parts.push(` · ${summary.errors.toLocaleString()} skipped (no permission)`);
  $('scan-meta').replaceChildren(...parts);
  $('scan-meta').title = meta.scanRoot;
}

function renderStats() {
  const { summary, meta } = state.data;
  $('stat-reclaimable').textContent = fmt(summary.reclaimable);
  const pct = summary.total ? Math.round((summary.reclaimable / summary.total) * 100) : 0;
  $('stat-reclaimable-sub').textContent = `${pct}% of what was scanned is rebuildable cache or junk`;
  $('stat-total').textContent = fmt(summary.total);
  $('stat-review').textContent = fmt(summary.breakdown.review);
  $('stat-freed').textContent = fmt(summary.freed);
  const note = $('freed-note');
  if (summary.freed > 0) {
    note.hidden = false;
    note.textContent = meta.demo
      ? `${summary.trashedCount} item(s) “moved to Trash” in demo mode. Nothing on your disk changed.`
      : `${summary.trashedCount} item(s) moved to your Trash. Empty the Trash to get the space back; until then you can restore anything.`;
  } else note.hidden = true;
}

function buildItems(node) {
  const val = (c) => (state.filterSafe ? c.breakdown?.safe || 0 : c.size);
  const kids = (node.children ?? []).filter((c) => val(c) > 0).sort((a, b) => val(b) - val(a));
  let shown = kids;
  let rest = [];
  if (kids.length > MAX_BARS) {
    shown = kids.slice(0, MAX_BARS - 1);
    rest = kids.slice(MAX_BARS - 1);
  }
  const items = shown.map((c) => ({
    id: c.id,
    name: c.kind === 'dir' ? c.name : c.name,
    value: val(c),
    segments: state.filterSafe ? [{ cat: 'safe', value: val(c) }] : CATS.map((cat) => ({ cat, value: c.breakdown?.[cat] || 0 })),
    locked: !!c.diagnosis?.locked,
    drillable: isDrillable(c),
  }));
  if (rest.length) {
    const seg = {};
    for (const cat of CATS) seg[cat] = 0;
    let v = 0;
    for (const r of rest) {
      v += val(r);
      for (const cat of CATS) seg[cat] += state.filterSafe ? (cat === 'safe' ? val(r) : 0) : r.breakdown?.[cat] || 0;
    }
    items.push({ id: -1, name: `${rest.length} more items`, value: v, segments: CATS.map((cat) => ({ cat, value: seg[cat] })), locked: false, drillable: false });
  }
  return { items, rest };
}

let chartRefs = null;

function renderChart() {
  const node = current();
  const { items } = buildItems(node);
  const svg = $('radial');
  const empty = $('empty');
  const canGoUp = state.stack.length > 1;
  const b = node.breakdown || {};
  const subtitle = state.filterSafe ? `${fmt(b.safe || 0)} safe to clean` : b.safe ? `${fmt(b.safe)} safe to clean` : `${(node.fileCount || 0).toLocaleString()} files`;

  $('table-view').hidden = state.view !== 'table';
  svg.style.display = state.view === 'chart' ? '' : 'none';

  if (!items.length) {
    empty.hidden = false;
    empty.textContent = state.filterSafe ? 'Nothing safe to clean in this folder.' : 'This folder is empty (or only had items too small to show).';
  } else empty.hidden = true;

  chartRefs = renderRadial(svg, {
    items,
    center: { name: node.name, size: state.filterSafe ? b.safe || 0 : node.size, breakdown: state.filterSafe ? { safe: b.safe || 0 } : b, subtitle, canGoUp },
    scale: state.scale,
    format: fmt,
    selectedId: state.selectedId,
  });
  if (state.view === 'table') renderTable(node);
  renderLegend(node);
}

function renderTable(node) {
  const val = (c) => (state.filterSafe ? c.breakdown?.safe || 0 : c.size);
  const kids = (node.children ?? []).filter((c) => val(c) > 0).sort((a, b) => val(b) - val(a));
  const rows = kids.map((c) => {
    const bd = c.breakdown || {};
    const total = c.size || 1;
    const cat = c.diagnosis?.category ?? dominantCat(c);
    return h(
      'tr',
      { class: isDrillable(c) || c.canTrash ? 'clickable' : '', onclick: () => activate(c.id) },
      h('td', {}, c.diagnosis?.locked ? lockIcon() : null, ` ${c.name}`),
      h('td', {}, pill(cat, c.diagnosis && !c.diagnosis.inherited ? c.diagnosis.label : CAT_NAME[cat])),
      h('td', { class: 'num' }, fmt(val(c))),
      h('td', {}, h('div', { class: 'mini', role: 'img', 'aria-label': CATS.map((k) => `${CAT_NAME[k]} ${fmt(bd[k] || 0)}`).join(', ') },
        ...CATS.filter((k) => bd[k] > 0).map((k) => {
          const s = h('span', { class: `sw-${k}` });
          s.style.width = `${Math.max(1, (bd[k] / total) * 100)}%`;
          return s;
        }))),
    );
  });
  $('table-view').replaceChildren(
    h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Diagnosis'), h('th', { class: 'num' }, 'Size'), h('th', {}, 'Breakdown'))), h('tbody', {}, rows)),
  );
}

function renderLegend(node) {
  const b = node.breakdown || {};
  $('legend').replaceChildren(
    ...CATS.map((c) => h('span', { class: 'legend-item' }, h('span', { class: `sw sw-${c}` }), CAT_NAME[c], ' ', h('b', {}, fmt(b[c] || 0)))),
    h('span', { class: 'legend-item' }, lockIcon(), 'Locked: can never be deleted'),
  );
}

function renderCrumbs() {
  const crumbs = state.stack.map((id, i) => {
    const n = state.byId.get(id);
    const last = i === state.stack.length - 1;
    const b = h('button', { class: `crumb${last ? ' is-current' : ''}`, title: n.path, 'aria-current': last ? 'page' : null, onclick: () => !last && goTo(state.stack.slice(0, i + 1)) }, i === 0 ? n.path : n.name);
    return i ? [h('span', { class: 'crumb-sep', 'aria-hidden': 'true' }, '›'), b] : [b];
  });
  $('crumbs').replaceChildren(...crumbs.flat());
}

function trashButton(node, small = true) {
  return h('button', { class: `btn btn-trash${small ? ' btn-sm' : ''}`, onclick: (e) => { e.stopPropagation(); askConfirm(node); } }, 'Move to Trash');
}

function renderInspector() {
  const n = (state.selectedId && state.byId.get(state.selectedId)) || current();
  const d = n.diagnosis;
  const cat = d?.category ?? dominantCat(n);
  const isCurrent = n === current();
  const parts = [
    h('div', { class: 'insp-kicker' }, isCurrent ? 'Current folder' : n.kind === 'file' ? 'Selected file' : 'Selected'),
    h('div', { class: 'insp-title' }, d?.locked ? lockIcon() : null, d?.locked ? ' ' : '', d && !d.inherited ? d.label : n.name),
    h('div', { class: 'insp-path' }, n.kind === 'other' ? `${n.path} (grouped)` : n.path),
    h('div', { class: 'insp-row' }, h('span', { class: 'insp-size' }, fmt(n.size)), d ? pill(cat) : null, n.mtimeMs ? h('span', { class: 'stat-sub' }, `modified ${ago(n.mtimeMs)}`) : null),
  ];
  if (d) parts.push(h('p', { class: 'insp-reason' }, d.inherited ? `Inside “${d.label}”. ${d.reason}` : d.reason));
  else if (n.breakdown?.safe) parts.push(h('p', { class: 'insp-reason' }, `Contains ${fmt(n.breakdown.safe)} of safe-to-clean items. Open it to see them.`));
  else parts.push(h('p', { class: 'insp-reason' }, 'No cleanup rule matched this item. Space Radar only offers things it is confident about.'));

  const actions = [];
  if (n.canTrash) actions.push(trashButton(n, false));
  if (!isCurrent && isDrillable(n)) actions.push(h('button', { class: 'btn', onclick: () => goTo(chainTo(n.id)) }, 'Open folder'));
  if (actions.length) parts.push(h('div', { class: 'insp-actions' }, actions));
  if (!n.canTrash && n.blocker) parts.push(h('div', { class: 'insp-blocker' }, lockIcon(), n.blocker));
  else if (d?.locked) parts.push(h('div', { class: 'insp-blocker' }, lockIcon(), 'Protected: Space Radar will never delete this.'));
  $('inspector').replaceChildren(...parts);
}

function collect(cat) {
  const out = [];
  const stack = [state.data.root];
  while (stack.length) {
    const n = stack.pop();
    const d = n.diagnosis;
    if (d && !d.inherited && d.category === cat && n.kind !== 'other') {
      out.push(n);
      continue;
    }
    for (const c of n.children ?? []) stack.push(c);
  }
  return out.sort((a, b) => b.size - a.size);
}

function renderActions() {
  const safe = collect('safe');
  const review = collect('review');
  $('count-safe').textContent = safe.length ? `(${safe.length})` : '';
  $('count-review').textContent = review.length ? `(${review.length})` : '';
  document.querySelectorAll('.tab').forEach((t) => {
    const on = t.dataset.tab === state.tab;
    t.classList.toggle('is-on', on);
    t.setAttribute('aria-selected', String(on));
  });
  const list = state.tab === 'safe' ? safe : review;
  const items = list.slice(0, 80).map((n) => {
    const d = n.diagnosis;
    let action;
    if (n.canTrash) action = trashButton(n);
    else if (d.action === 'manual') action = h('span', { class: 'manual-note' }, 'Empty it from your OS');
    else action = h('span', { class: 'manual-note', title: n.blocker ?? '' }, 'Not removable here');
    return h(
      'li',
      { class: 'action' },
      h('button', { class: 'action-name', title: `Show ${n.name} in the chart`, onclick: () => reveal(n.id) }, d.label),
      h('span', { class: 'action-size' }, fmt(n.size)),
      h('span', { class: 'action-reason' }, d.reason),
      h('span', { class: 'action-btn' }, action),
      h('span', { class: 'action-path', title: n.path }, n.path),
    );
  });
  $('action-list').replaceChildren(
    ...(items.length ? items : [h('li', { class: 'action-empty' }, state.tab === 'safe' ? 'Nothing left that is safe to clean. Nice!' : 'Nothing that needs review.')]),
  );
}

function renderFoot() {
  const { meta, summary } = state.data;
  const kids = [];
  if (summary.errors && meta.errorSamples?.length) {
    kids.push(
      h('details', {}, h('summary', {}, `${summary.errors.toLocaleString()} item(s) couldn’t be read and were skipped (their size isn’t counted)`),
        h('ul', {}, meta.errorSamples.map((e) => h('li', {}, h('code', {}, e.code), ' ', e.path)))),
    );
  }
  kids.push(h('p', {}, 'Space Radar only ever moves items to your OS Trash / Recycle Bin, never deletes permanently. System folders, .git history and your own source code are locked.'));
  $('foot').replaceChildren(...kids);
}

function renderAll() {
  renderHeader();
  renderStats();
  renderCrumbs();
  renderChart();
  renderInspector();
  renderActions();
  renderFoot();
}

// ---------------------------------------------------------------------------
// Interaction
// ---------------------------------------------------------------------------
function goTo(stack) {
  state.stack = stack;
  state.selectedId = null;
  hideTooltip();
  renderCrumbs();
  renderChart();
  renderInspector();
}

function activate(id) {
  if (id === -1) return;
  const n = state.byId.get(id);
  if (!n) return;
  if (isDrillable(n)) goTo([...state.stack, id]);
  else {
    state.selectedId = id;
    renderChart();
    renderInspector();
  }
}

function reveal(id) {
  const chain = chainTo(id);
  if (!chain.length) return;
  state.stack = chain.slice(0, -1).length ? chain.slice(0, -1) : chain;
  state.selectedId = id;
  if (state.filterSafe && !(state.byId.get(id)?.breakdown?.safe > 0)) {
    state.filterSafe = false;
    $('filter-safe').checked = false;
  }
  renderCrumbs();
  renderChart();
  renderInspector();
  $('radial').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function setHot(id) {
  if (!chartRefs) return;
  state.hotId = id;
  chartRefs.bars.classList.toggle('has-hot', id !== null);
  for (const [bid, g] of chartRefs.barEls) g.classList.toggle('is-hot', bid === id);
  for (const [lid, t] of chartRefs.labelEls) t.classList.toggle('is-hot', lid === id);
}

const tooltip = $('tooltip');
function showTooltip(id, x, y) {
  const n = state.byId.get(id);
  const node = current();
  let content;
  if (id === -1) {
    const { rest } = buildItems(node);
    content = [h('div', { class: 'tt-title' }, `${rest.length} smaller items`), h('div', { class: 'tt-hint' }, 'Switch to Table view to see every item.')];
  } else if (n) {
    const d = n.diagnosis;
    const b = n.breakdown || {};
    const pct = node.size ? ((n.size / node.size) * 100).toFixed(1) : '0';
    content = [
      h('div', { class: 'tt-title' }, n.name),
      h('div', { class: 'tt-path' }, n.path),
      h('div', { class: 'tt-size' }, h('b', {}, fmt(n.size)), ` · ${pct}% of ${node.name}`, n.mtimeMs ? ` · modified ${ago(n.mtimeMs)}` : ''),
    ];
    if (d) content.push(h('div', { class: 'tt-diag' }, h('div', {}, pill(d.category, d.inherited ? `${CAT_NAME[d.category]} (inside ${d.label})` : d.label)), h('div', { class: 'tt-reason' }, d.reason)));
    const rows = CATS.filter((c) => b[c] > 0);
    if (rows.length > 1 || !d) {
      content.push(h('div', { class: 'tt-bd' }, rows.map((c) => [h('span', { class: `sw sw-${c}` }), h('span', {}, CAT_NAME[c]), h('span', { class: 'num' }, fmt(b[c]))]).flat()));
    }
    content.push(h('div', { class: 'tt-hint' }, isDrillable(n) ? 'Click to open this folder' : n.canTrash ? 'Click to select, then Move to Trash' : 'Click to select'));
  } else return;
  tooltip.replaceChildren(...content);
  tooltip.hidden = false;
  positionTooltip(x, y);
}
function positionTooltip(x, y) {
  const r = tooltip.getBoundingClientRect();
  let left = x + 16;
  let top = y + 16;
  if (left + r.width > window.innerWidth - 8) left = x - r.width - 16;
  if (top + r.height > window.innerHeight - 8) top = Math.max(8, y - r.height - 16);
  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${top}px`;
}
function hideTooltip() {
  tooltip.hidden = true;
  setHot(null);
}

function idFromEvent(e) {
  const g = e.target.closest?.('[data-id]');
  return g ? Number(g.getAttribute('data-id')) : null;
}

function bindChart() {
  const svg = $('radial');
  svg.addEventListener('mousemove', (e) => {
    const id = idFromEvent(e);
    if (id === null) {
      if (state.hotId !== null) hideTooltip();
      return;
    }
    if (id !== state.hotId) {
      setHot(id);
      showTooltip(id, e.clientX, e.clientY);
    } else positionTooltip(e.clientX, e.clientY);
  });
  svg.addEventListener('mouseleave', hideTooltip);
  svg.addEventListener('click', (e) => {
    if (e.target.closest('.r-center-hit')) {
      if (state.stack.length > 1) goTo(state.stack.slice(0, -1));
      return;
    }
    const id = idFromEvent(e);
    if (id !== null) activate(id);
  });
  svg.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target.closest('.r-center-hit')) {
      e.preventDefault();
      if (state.stack.length > 1) goTo(state.stack.slice(0, -1));
      return;
    }
    const id = idFromEvent(e);
    if (id !== null) {
      e.preventDefault();
      activate(id);
    }
  });
  svg.addEventListener('focusin', (e) => {
    const id = idFromEvent(e);
    if (id === null) return;
    const r = e.target.getBoundingClientRect();
    setHot(id);
    showTooltip(id, r.right, r.top);
  });
  svg.addEventListener('focusout', hideTooltip);
}

function bindControls() {
  $('filter-safe').addEventListener('change', (e) => {
    state.filterSafe = e.target.checked;
    renderChart();
  });
  document.querySelectorAll('[data-scale]').forEach((b) =>
    b.addEventListener('click', () => {
      state.scale = b.dataset.scale;
      document.querySelectorAll('[data-scale]').forEach((x) => {
        x.classList.toggle('is-on', x === b);
        x.setAttribute('aria-pressed', String(x === b));
      });
      renderChart();
    }),
  );
  document.querySelectorAll('[data-view]').forEach((b) =>
    b.addEventListener('click', () => {
      state.view = b.dataset.view;
      document.querySelectorAll('[data-view]').forEach((x) => {
        x.classList.toggle('is-on', x === b);
        x.setAttribute('aria-pressed', String(x === b));
      });
      renderChart();
    }),
  );
  document.querySelectorAll('.tab').forEach((t) =>
    t.addEventListener('click', () => {
      state.tab = t.dataset.tab;
      renderActions();
    }),
  );
  $('confirm-cancel').addEventListener('click', closeConfirm);
  $('confirm-ok').addEventListener('click', doTrash);
  $('confirm-check').addEventListener('change', updateConfirmButton);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.pending) closeConfirm();
    if (e.key === 'Backspace' && !state.pending && document.activeElement?.tagName !== 'INPUT' && state.stack.length > 1) {
      goTo(state.stack.slice(0, -1));
    }
  });
}

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------
function askConfirm(node) {
  state.pending = node;
  const review = node.diagnosis?.category === 'review';
  $('confirm-text').replaceChildren('Move ', h('b', {}, node.diagnosis?.label ?? node.name), ' (', h('b', {}, fmt(node.size)), ') to the Trash?', state.data.meta.demo ? ' (demo: nothing on disk changes)' : '');
  $('confirm-path').textContent = node.path;
  $('confirm-check-wrap').hidden = !review;
  $('confirm-check').checked = false;
  $('confirm').hidden = false;
  updateConfirmButton();
  (review ? $('confirm-check') : $('confirm-ok')).focus();
}

function updateConfirmButton() {
  const needsCheck = state.pending?.diagnosis?.category === 'review';
  $('confirm-ok').disabled = state.busy || (needsCheck && !$('confirm-check').checked);
}

function closeConfirm() {
  state.pending = null;
  $('confirm').hidden = true;
}

function toast(msg, err = false) {
  const t = h('div', { class: `toast${err ? ' err' : ''}`, role: err ? 'alert' : 'status' }, msg);
  $('toasts').appendChild(t);
  setTimeout(() => t.remove(), err ? 7000 : 4500);
}

async function doTrash() {
  const node = state.pending;
  if (!node || state.busy) return;
  state.busy = true;
  updateConfirmButton();
  $('confirm-ok').textContent = 'Moving…';
  try {
    const res = await fetch('/api/trash', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Space-Radar-Token': TOKEN },
      body: JSON.stringify({ id: node.id }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
    closeConfirm();
    toast(`Moved ${node.diagnosis?.label ?? node.name} to Trash: ${fmt(body.freed)} freed`);
    if (state.selectedId === node.id) state.selectedId = null;
    await load();
    renderAll();
    const f = $('stat-freed');
    f.classList.remove('bump');
    void f.getBoundingClientRect();
    f.classList.add('bump');
  } catch (err) {
    toast(err.message, true);
  } finally {
    state.busy = false;
    $('confirm-ok').textContent = 'Move to Trash';
    updateConfirmButton();
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
bindChart();
bindControls();
load()
  .then(renderAll)
  .catch((err) => {
    $('scan-meta').textContent = err.message;
    toast(err.message, true);
  });
