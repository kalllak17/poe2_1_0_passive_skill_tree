'use strict';
// PoE2 passive tree planner. Reads the GGG tree export (data.json + assets/) directly.
const DATA = document.documentElement.dataset.tree || 'tree/';  // folder with data.json + assets/
const POB_TREE_VERSION = '0_6';
const MAX_POINTS = 123;      // level 100 (99) + 24 from quests
const MAX_WS_POINTS = 24;
const MAX_ASC_POINTS = 8;
const COLORS = { main: '#e0b45c', ws1: '#e0604c', ws2: '#58c07a', edge: '#4a4232', path: '#7fb2ff', remove: '#b050ff' };

const $ = s => document.querySelector(s);
const cv = $('#cv'), ctx = cv.getContext('2d'), tip = $('#tip');

let T;                 // raw tree data
let N = {};            // id -> node (augmented)
let adj = {};          // id -> Set(id)
let edges = [];        // [a, b, arc|null]
const sheets = {};     // name -> {img, frames, scale}
let classStarts = {};  // classIndex -> start node id
let ascInfo = {};      // ascId -> {name, classIndex, start, offX, offY, bgIndex}

const S = {            // build state
  cls: 1, asc: '', mode: 'main', attr: 'str',
  main: new Set(), ws1: new Set(), ws2: new Set(), ascSet: new Set(),
  attrChoice: {},      // nodeId -> 'str'|'dex'|'int'
};
const V = { x: 0, y: 0, z: 0.05 };  // view: world point at screen centre, zoom (px per world unit)
let hover = null, preview = { add: new Set(), remove: new Set() }, searchHits = new Set(), statTab = 'main';

// ---------- loading ----------
async function loadJSON(p) { const r = await fetch(DATA + p); if (!r.ok) throw new Error(p + ': ' + r.status); return r.json(); }
function loadImg(p) { return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error(p)); i.src = DATA + p; }); }
async function loadSheet(name) {
  const j = await loadJSON('assets/' + name + '.json');
  const img = await loadImg('assets/' + j.meta.image);
  sheets[name] = { img, frames: j.frames, scale: parseFloat(j.meta.scale) || 1 };
}

async function init() {
  T = await loadJSON('data.json');
  const names = ['skills', 'skills-disabled', 'frame', 'group-background', 'background', 'mastery-effect-active', 'line'];
  await Promise.all(names.map(loadSheet));
  const bgClasses = ['druid', 'duelist', 'huntress', 'mercenary', 'monk', 'ranger', 'shadow', 'sorceress', 'warrior', 'witch'];
  await Promise.all(bgClasses.map(c => loadSheet('background-' + c).catch(() => null)));
  buildGraph();
  setupUI();
  restore();
  resize();
  fitView();
  $('#loading').remove();
}

function stripMarkup(s) { return s.replace(/<[^>]*>\{([^}]*)\}/g, '$1').replace(/\[([^\]|]+)\|([^\]]+)\]/g, '$2').replace(/\[([^\]]+)\]/g, '$1'); }

function nodeKind(n) {
  if (n.classStartIndex) return 'start';
  if (n.isAscendancyStart) return 'ascStart';
  if (n.isMastery) return 'mastery';
  if (n.isJewelSocket) return 'jewel';
  if (n.isKeystone) return 'keystone';
  if (n.isNotable) return 'notable';
  return 'normal';
}

function buildGraph() {
  const raw = T.nodes;
  // ascendancy metadata (names from class list, fallback to start node name)
  T.classes.forEach((c, ci) => c.ascendancies.forEach((a, ai) => {
    ascInfo[a.id] = { name: a.name, classIndex: ci, bgIndex: ai + 1 };
  }));
  for (const [id, n] of Object.entries(raw)) {
    if (id === 'root') continue;
    const node = Object.assign({}, n, { id, kind: nodeKind(n) });
    node.deg = n.out.length + n.in.length;
    N[id] = node;
    if (n.classStartIndex) n.classStartIndex.forEach(ci => classStarts[ci] = id);
    if (n.isAscendancyStart) {
      const a = ascInfo[n.ascendancyId] || (ascInfo[n.ascendancyId] = { classIndex: guessClass(n.ascendancyId) });
      a.start = id; if (!a.name) a.name = n.name;
    }
  }
  // ascendancy placement: move each ascendancy's bounding box centre to the tree centre
  const bb = {};
  for (const n of Object.values(N)) if (n.ascendancyId && n.x !== undefined) {
    const b = bb[n.ascendancyId] || (bb[n.ascendancyId] = [1e9, 1e9, -1e9, -1e9]);
    b[0] = Math.min(b[0], n.x); b[1] = Math.min(b[1], n.y); b[2] = Math.max(b[2], n.x); b[3] = Math.max(b[3], n.y);
  }
  for (const [aid, b] of Object.entries(bb)) {
    const a = ascInfo[aid] || (ascInfo[aid] = { name: aid, classIndex: guessClass(aid) });
    a.offX = -(b[0] + b[2]) / 2; a.offY = -(b[1] + b[3]) / 2;
  }
  // variant ascendancies (e.g. Abyssal Lich = Lich nodes + overridePairs) have no nodes of their own
  for (const [aid, a] of Object.entries(ascInfo)) {
    if (a.start) continue;
    const base = Object.keys(ascInfo).find(b => b !== aid && aid.startsWith(b) && ascInfo[b].start);
    if (base) Object.assign(a, { base, start: ascInfo[base].start, offX: ascInfo[base].offX, offY: ascInfo[base].offY });
  }
  for (const n of Object.values(N)) {
    if (n.x === undefined) continue;
    const a = n.ascendancyId && ascInfo[n.ascendancyId];
    n.wx = n.x + (a ? a.offX : 0); n.wy = n.y + (a ? a.offY : 0);
  }
  // edges
  const seen = new Set();
  for (const n of Object.values(N)) adj[n.id] = new Set();
  for (const n of Object.values(N)) {
    const arcs = {};
    (n.connections || []).forEach(c => arcs[c.to] = c);
    for (const o of n.out) {
      if (o === n.id || !N[o]) continue;
      const key = n.id < o ? n.id + '-' + o : o + '-' + n.id;
      if (seen.has(key)) continue; seen.add(key);
      adj[n.id].add(o); adj[o].add(n.id);
      const m = N[o];
      if (n.kind === 'mastery' || m.kind === 'mastery') continue;   // decorative links, not drawn
      if (!!n.ascendancyId !== !!m.ascendancyId) continue;                // class start -> ascendancy start
      if (n.classStartIndex || m.classStartIndex) { edges.push([n.id, o, null]); continue; }
      let arc = null;
      const c = arcs[o] || ((m.connections || []).find(c => c.to === n.id));
      if (c && c.orbit) arc = [c.orbitX, c.orbitY];
      else if (n.group === m.group && n.orbit === m.orbit && n.orbit > 0) { const g = T.groups[n.group]; if (g) arc = [g.x, g.y]; }
      edges.push([n.id, o, arc]);
    }
  }
}
function guessClass(aid) {
  const base = aid.replace(/\d+\w*$/, '');
  return T.classes.findIndex(c => c.name === base);
}

// ---------- node helpers ----------
function overrideFor(n) {
  const c = T.classes[S.cls], ov = c && c.overridePairs;
  if (n.isGenericAttribute && S.attrChoice[n.id]) {
    const sk = { str: '26297', dex: '14927', int: '57022' }[S.attrChoice[n.id]];
    return T.skillOverrides[sk];
  }
  const asc = S.asc && T.classes[S.cls].ascendancies.find(a => a.id === S.asc);
  const aov = asc && asc.overridePairs;
  if (aov && !Array.isArray(aov) && aov[n.id] !== undefined && T.skillOverrides[aov[n.id]]) return T.skillOverrides[aov[n.id]];
  if (ov && !Array.isArray(ov) && ov[n.id] !== undefined) return T.skillOverrides[ov[n.id]];
  return null;
}
function treeAsc() { return S.asc && ascInfo[S.asc] ? (ascInfo[S.asc].base || S.asc) : ''; }
function shown(n) { return Object.assign({}, n, overrideFor(n) || {}); }

function visible(n) {
  if (n.x === undefined || n.kind === 'start' && false) return false;
  if (n.deg === 0 && !n.isGenericAttribute) return false;
  if (n.ascendancyId) return n.ascendancyId === treeAsc();
  if (n.unlockConstraint) return unlocked(n);
  return true;
}
function unlocked(n) {
  const u = n.unlockConstraint; if (!u) return true;
  if (u.ascendancy && u.ascendancy !== S.asc) return false;
  if (u.nodes && u.nodes.length) return u.nodes.some(x => allocSet(String(x)));
  return true;
}
function allocSet(id) {
  if (S.main.has(id)) return 'main';
  if (S.ws1.has(id)) return 'ws1';
  if (S.ws2.has(id)) return 'ws2';
  if (S.ascSet.has(id)) return 'asc';
  if (id === classStarts[S.cls]) return 'main';
  if (S.asc && ascInfo[S.asc] && id === ascInfo[S.asc].start) return 'asc';
  return null;
}
function traversable(n) {
  if (!visible(n) || n.kind === 'mastery') return false;
  if (n.classStartIndex) return n.id === classStarts[S.cls];
  if (n.isMultipleChoiceOption) return false;
  return true;
}

// ---------- pathing ----------
function sourcesFor(mode) {
  if (mode === 'asc') return new Set([ascInfo[S.asc].start, ...S.ascSet]);
  const s = new Set([classStarts[S.cls], ...S.main]);
  if (mode === 'ws1') S.ws1.forEach(x => s.add(x));
  if (mode === 'ws2') S.ws2.forEach(x => s.add(x));
  return s;
}
function findPath(target, mode) {
  const src = sourcesFor(mode);
  if (src.has(target)) return [];
  const isAsc = mode === 'asc';
  const prev = new Map(), q = [];
  for (const s of src) { prev.set(s, null); q.push(s); }
  // nodes allocated in other sets block paths (cannot double-allocate)
  while (q.length) {
    const cur = q.shift();
    for (const nb of adj[cur] || []) {
      if (prev.has(nb)) continue;
      const n = N[nb];
      if (!traversable(n)) continue;
      if (!!n.ascendancyId !== isAsc) continue;
      const a = allocSet(nb); if (a && !src.has(nb)) continue;
      prev.set(nb, cur);
      if (nb === target) {
        const path = []; let p = nb;
        while (p !== null && !src.has(p)) { path.push(p); p = prev.get(p); }
        return path.reverse();
      }
      q.push(nb);
    }
  }
  return null;
}
// After a removal, prune nodes no longer connected to their roots. Works on copies when dry.
function prune(st) {
  const reach = (roots, allowed) => {
    const seen = new Set(roots), q = [...roots];
    while (q.length) { const c = q.shift(); for (const nb of adj[c] || []) if (!seen.has(nb) && allowed.has(nb)) { seen.add(nb); q.push(nb); } }
    return seen;
  };
  const start = classStarts[S.cls];
  const m = reach([start], st.main); st.main = new Set([...st.main].filter(x => m.has(x)));
  for (const k of ['ws1', 'ws2']) {
    const r = reach([start], new Set([...st.main, ...st[k]]));
    st[k] = new Set([...st[k]].filter(x => r.has(x)));
  }
  if (S.asc && ascInfo[S.asc]) {
    const r = reach([ascInfo[S.asc].start], st.ascSet);
    st.ascSet = new Set([...st.ascSet].filter(x => r.has(x)));
  } else st.ascSet = new Set();
  // drop unlock-constrained nodes whose constraint vanished
  const all = id => st.main.has(id) || st.ws1.has(id) || st.ws2.has(id) || st.ascSet.has(id);
  for (const k of ['main', 'ws1', 'ws2']) for (const id of st[k]) {
    const u = N[id].unlockConstraint;
    if (u && ((u.ascendancy && u.ascendancy !== S.asc) || (u.nodes && !u.nodes.some(x => all(String(x)))))) st[k].delete(id);
  }
  return st;
}
function removalSet(id) {
  const st = { main: new Set(S.main), ws1: new Set(S.ws1), ws2: new Set(S.ws2), ascSet: new Set(S.ascSet) };
  for (const k of ['main', 'ws1', 'ws2', 'ascSet']) st[k].delete(id);
  prune(st);
  const gone = new Set([id]);
  for (const k of ['main', 'ws1', 'ws2', 'ascSet']) for (const x of S[k]) if (!st[k].has(x)) gone.add(x);
  return { st, gone };
}
function modeFor(n) { return n.ascendancyId ? 'asc' : S.mode; }

function clickNode(id) {
  const n = N[id];
  const a = allocSet(id);
  if (a) {
    if (n.classStartIndex || n.isAscendancyStart) return;
    const { st } = removalSet(id);
    Object.assign(S, st);
  } else {
    const mode = modeFor(n);
    const path = findPath(id, mode);
    if (!path) return;
    const set = mode === 'asc' ? S.ascSet : S[mode];
    for (const p of path) {
      set.add(p);
      if (N[p].isGenericAttribute && !S.attrChoice[p]) S.attrChoice[p] = S.attr;
    }
  }
  for (const k of Object.keys(S.attrChoice)) if (!allocSet(k)) delete S.attrChoice[k];
  changed();
}

// ---------- points & stats ----------
function grantedPoints() {
  let main = 0, ws = 0;
  for (const id of [...S.main, ...S.ascSet]) {
    const n = N[id];
    main += (n.grantedPassivePoints || 0) + (n.passivePointsGranted || 0);
    ws += n.weaponPassivePointsGranted || 0;
  }
  return { main, ws };
}
function cost(set) { let c = 0; for (const id of set) if (!N[id].isFree) c++; return c; }

function aggregate(ids) {
  const map = new Map();
  for (const id of ids) {
    const n = shown(N[id]);
    for (const raw of n.stats || []) {
      for (const line of stripMarkup(raw).split('\n')) {
        const nums = (line.match(/-?\d+(\.\d+)?/g) || []).map(Number);
        const key = line.replace(/-?\d+(\.\d+)?/g, '#');
        const e = map.get(key);
        if (!e) map.set(key, { nums: nums.slice(), count: 1 });
        else { e.count++; e.nums = e.nums.map((v, i) => v + (nums[i] || 0)); }
      }
    }
  }
  const out = [];
  for (const [key, e] of map) {
    let i = 0;
    const text = key.replace(/#/g, () => { const v = e.nums[i++]; return Number.isInteger(v) ? v : +v.toFixed(2); });
    out.push({ text, count: e.count, hasNum: e.nums.length > 0 });
  }
  out.sort((a, b) => a.text.localeCompare(b.text));
  return out;
}
function attributes(ids) {
  const c = T.classes[S.cls];
  const a = { str: c.base_str, dex: c.base_dex, int: c.base_int };
  for (const id of ids) {
    const n = N[id];
    a.str += n.grantedStrength || 0; a.dex += n.grantedDexterity || 0; a.int += n.grantedIntelligence || 0;
    if (n.isGenericAttribute && S.attrChoice[id]) a[S.attrChoice[id]] += 5;
  }
  return a;
}

function renderSide() {
  const g = grantedPoints();
  const used = cost(S.main), max = MAX_POINTS + g.main;
  const wsMax = MAX_WS_POINTS + g.ws;
  const ascUsed = [...S.ascSet].filter(id => !N[id].isFree).length;
  const row = (label, u, m) => `<div class="pt"><span>${label}</span><span class="${u > m ? 'over' : ''}">${u} / ${m}</span></div>`;
  $('#points').innerHTML = row('Passive points', used, max) + row('Weapon set 1', cost(S.ws1), wsMax) +
    row('Weapon set 2', cost(S.ws2), wsMax) + (S.asc ? row('Ascendancy points', ascUsed, MAX_ASC_POINTS) : '');

  const ids = [...S.main, ...S.ascSet, ...(statTab === 'ws1' ? S.ws1 : statTab === 'ws2' ? S.ws2 : [])];
  const at = attributes(ids);
  $('#attrs').innerHTML = `<span class="s">Str ${at.str}</span><span class="d">Dex ${at.dex}</span><span class="i">Int ${at.int}</span>`;
  const ks = ids.filter(id => N[id].isKeystone).map(id => N[id].name);
  let html = ks.map(k => `<div class="k">${esc(k)}</div>`).join('');
  const st = aggregate(ids.filter(id => !N[id].isKeystone));
  html += st.map(s => `<div>${esc(s.text)}${!s.hasNum && s.count > 1 ? ` <span class="muted">×${s.count}</span>` : ''}</div>`).join('');
  if (statTab !== 'main') {
    const only = aggregate([...S[statTab]]);
    html += `<div class="grp">Only from ${statTab === 'ws1' ? 'weapon set 1' : 'weapon set 2'}</div>` +
      (only.length ? only.map(s => `<div>${esc(s.text)}</div>`).join('') : '<div class="muted">nothing yet</div>');
  }
  $('#stats').innerHTML = html || '<div class="muted">Allocate nodes to see stats.</div>';
}
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]); }

// ---------- UI ----------
function setupUI() {
  const cs = $('#classSel');
  T.classes.forEach((c, i) => { if (classStarts[i]) cs.add(new Option(c.name, i)); });
  cs.onchange = () => { setClass(+cs.value); };
  $('#ascSel').onchange = e => { setAsc(e.target.value); };
  $('#modeSeg').onclick = e => { const m = e.target.dataset.mode; if (!m) return; S.mode = m; segOn('#modeSeg', e.target); hoverUpdate(); draw(); };
  $('#attrSeg').onclick = e => { const a = e.target.dataset.attr; if (!a) return; S.attr = a; segOn('#attrSeg', e.target); };
  $('#statTabs').onclick = e => { const t = e.target.dataset.tab; if (!t) return; statTab = t; segOn('#statTabs', e.target); renderSide(); };
  $('#resetBtn').onclick = () => { if (confirm('Reset all allocated nodes?')) { clearAlloc(); changed(); } };
  $('#fitBtn').onclick = () => { fitView(); draw(); };
  $('#pobBtn').onclick = copyPob;
  $('#search').oninput = e => doSearch(e.target.value);
  const total = Object.values(N).filter(n => !n.ascendancyId && n.deg > 0).length;
  $('#treeInfo').textContent = `Tree "${T.tree}" · ${total} passives · ${Object.keys(ascInfo).length} ascendancies`;

  let drag = null;
  cv.addEventListener('mousedown', e => { if (e.button === 0) drag = { x: e.clientX, y: e.clientY, vx: V.x, vy: V.y, moved: false }; });
  window.addEventListener('mousemove', e => {
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) { drag.moved = true; cv.classList.add('drag'); }
      if (drag.moved) { V.x = drag.vx - dx / V.z; V.y = drag.vy - dy / V.z; tip.hidden = true; draw(); return; }
    }
    if (e.target === cv) onHover(e);
  });
  window.addEventListener('mouseup', e => {
    if (drag && !drag.moved && e.target === cv) { const n = pick(e); if (n) { clickNode(n.id); onHover(e); } }
    drag = null; cv.classList.remove('drag');
  });
  cv.addEventListener('contextmenu', e => {
    e.preventDefault();
    const n = pick(e);
    if (n && n.isGenericAttribute && allocSet(n.id)) {
      const order = ['str', 'dex', 'int'];
      S.attrChoice[n.id] = order[(order.indexOf(S.attrChoice[n.id] || 'str') + 1) % 3];
      changed(); onHover(e);
    }
  });
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    const r = cv.getBoundingClientRect();
    const mx = e.clientX - r.left - r.width / 2, my = e.clientY - r.top - r.height / 2;
    const wx = V.x + mx / V.z, wy = V.y + my / V.z;
    V.z = Math.min(1.5, Math.max(0.015, V.z * Math.pow(1.0015, -e.deltaY)));
    V.x = wx - mx / V.z; V.y = wy - my / V.z;
    draw(); onHover(e);
  }, { passive: false });
  cv.addEventListener('mouseleave', () => { hover = null; tip.hidden = true; preview = { add: new Set(), remove: new Set() }; draw(); });
  window.addEventListener('resize', () => { resize(); draw(); });
}
function segOn(sel, btn) { document.querySelectorAll(sel + ' button').forEach(b => b.classList.toggle('on', b === btn)); }
function clearAlloc() { S.main = new Set(); S.ws1 = new Set(); S.ws2 = new Set(); S.ascSet = new Set(); S.attrChoice = {}; }

function setClass(ci, keep) {
  if (!keep && S.cls !== ci) clearAlloc();
  S.cls = ci;
  $('#classSel').value = ci;
  const as = $('#ascSel'); as.innerHTML = '';
  as.add(new Option('None', ''));
  Object.entries(ascInfo).filter(([, a]) => a.classIndex === ci && a.start)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .forEach(([id, a]) => as.add(new Option(a.name || id, id)));
  if (!keep) setAsc('', true); else as.value = S.asc;
  changed();
}
function setAsc(id, quiet) {
  if (S.asc !== id) S.ascSet = new Set();
  S.asc = id; $('#ascSel').value = id;
  const st = prune({ main: S.main, ws1: S.ws1, ws2: S.ws2, ascSet: S.ascSet });
  Object.assign(S, st);
  if (!quiet) changed();
}
function doSearch(q) {
  searchHits = new Set();
  q = q.trim().toLowerCase();
  if (q.length >= 2) for (const n of Object.values(N)) {
    if (!visible(n) || n.kind === 'mastery') continue;
    const s = shown(n);
    if (s.name.toLowerCase().includes(q) || (s.stats || []).some(x => stripMarkup(x).toLowerCase().includes(q))) searchHits.add(n.id);
  }
  $('#searchInfo').textContent = q.length >= 2 ? `${searchHits.size} matching nodes` : '';
  draw();
}

function changed() { save(); renderSide(); if ($('#search').value) doSearch($('#search').value); draw(); }

// ---------- persistence (localStorage + URL hash) ----------
function serialize() {
  const enc = s => [...s].join('.');
  const attrs = Object.entries(S.attrChoice).map(([k, v]) => k + v[0]).join('.');
  return ['v1', S.cls, S.asc, enc(S.main), enc(S.ws1), enc(S.ws2), enc(S.ascSet), attrs].join('~');
}
function save() { const s = serialize(); localStorage.setItem('poe2planner', s); history.replaceState(null, '', '#' + s); }
function restore() {
  const s = decodeURIComponent(location.hash.slice(1)) || localStorage.getItem('poe2planner') || '';
  const p = s.split('~');
  if (p[0] !== 'v1') { setClass(1); return; }
  const dec = x => new Set((x || '').split('.').filter(id => N[id]));
  S.cls = +p[1] || 1; S.asc = ascInfo[p[2]] ? p[2] : '';
  S.main = dec(p[3]); S.ws1 = dec(p[4]); S.ws2 = dec(p[5]); S.ascSet = dec(p[6]);
  S.attrChoice = {};
  (p[7] || '').split('.').filter(Boolean).forEach(t => { const m = t.match(/^(\d+)([sdi])$/); if (m) S.attrChoice[m[1]] = { s: 'str', d: 'dex', i: 'int' }[m[2]]; });
  setClass(S.cls, true);
}

// ---------- PoB export ----------
async function copyPob() {
  const c = T.classes[S.cls];
  const nodes = [...S.main, ...S.ws1, ...S.ws2, ...S.ascSet].map(Number).sort((a, b) => a - b);
  const byAttr = k => Object.entries(S.attrChoice).filter(([, v]) => v === k).map(([id]) => id).join(',');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
<Build level="100" targetVersion="0_1" className="${esc(c.name)}" ascendClassName="${esc(S.asc ? ascInfo[S.asc].name : 'None')}" mainSocketGroup="1" viewMode="TREE">
</Build>
<Tree activeSpec="1">
<Spec title="Planner" treeVersion="${POB_TREE_VERSION}" classInternalId="${S.cls}" ascendancyInternalId="${S.asc}" secondaryAscendClassId="0" nodes="${nodes.join(',')}" masteryEffects="">
${S.ws1.size ? `<WeaponSet1 nodes="${[...S.ws1].join(',')}"/>` : ''}
${S.ws2.size ? `<WeaponSet2 nodes="${[...S.ws2].join(',')}"/>` : ''}
<Sockets/>
<Overrides><AttributeOverride strNodes="${byAttr('str')}" dexNodes="${byAttr('dex')}" intNodes="${byAttr('int')}"/></Overrides>
</Spec>
</Tree>
</PathOfBuilding2>`;
  const stream = new Blob([xml]).stream().pipeThrough(new CompressionStream('deflate'));
  const buf = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = ''; buf.forEach(b => bin += String.fromCharCode(b));
  const code = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_');
  try { await navigator.clipboard.writeText(code); $('#pobInfo').textContent = 'PoB code copied. In PoB: Import/Export Build → paste → Import.'; }
  catch { prompt('Copy this PoB code:', code); }
}

// ---------- rendering ----------
function resize() {
  const r = cv.getBoundingClientRect(), d = devicePixelRatio || 1;
  cv.width = Math.round(r.width * d); cv.height = Math.round(r.height * d);
}
function fitView() {
  const r = cv.getBoundingClientRect();
  V.x = (T.min_x + T.max_x) / 2; V.y = (T.min_y + T.max_y) / 2;
  // ascendancies live outside the main tree in the export; fit the main tree instead
  let mx = 0; for (const n of Object.values(N)) if (!n.ascendancyId && visible(n)) mx = Math.max(mx, Math.abs(n.x), Math.abs(n.y));
  V.x = 0; V.y = 0;
  V.z = Math.min(r.width, r.height) / (2 * mx * 1.05);
}
function toWorld(e) {
  const r = cv.getBoundingClientRect();
  return [V.x + (e.clientX - r.left - r.width / 2) / V.z, V.y + (e.clientY - r.top - r.height / 2) / V.z];
}
const RADIUS = { normal: 50, notable: 76, keystone: 109, jewel: 76, ascStart: 45, start: 120, mastery: 0 };
function pick(e) {
  const [x, y] = toWorld(e);
  let best = null, bd = Infinity;
  for (const n of Object.values(N)) {
    if (!visible(n) || n.kind === 'mastery' || n.kind === 'start') continue;
    const r = Math.max(RADIUS[n.kind] * (n.ascendancyId && n.kind === 'normal' ? 1.4 : 1), 8 / V.z);
    const d = (n.wx - x) ** 2 + (n.wy - y) ** 2;
    if (d < r * r && d < bd) { bd = d; best = n; }
  }
  return best;
}
function onHover(e) {
  const n = pick(e);
  hover = n;
  hoverUpdate();
  if (!n) { tip.hidden = true; draw(); return; }
  const s = shown(n);
  const type = n.isAscendancyStart ? 'Ascendancy start' : n.kind === 'keystone' ? 'Keystone' : n.kind === 'notable' ? 'Notable' :
    n.kind === 'jewel' ? 'Jewel socket' : n.isGenericAttribute ? 'Attribute' : 'Passive';
  let h = `<div class="n">${esc(stripMarkup(s.name))}</div><div class="t">${type}${n.ascendancyId ? ' · ' + esc(ascInfo[n.ascendancyId]?.name || n.ascendancyId) : ''} · #${n.id}</div>`;
  h += (s.stats || []).map(x => `<div class="st">${esc(stripMarkup(x)).replace(/\n/g, '<br>')}</div>`).join('');
  if (n.isMultipleChoice) {
    const opts = Object.values(N).filter(o => o.multipleChoiceParent == n.id || o.multipleChoiceParent === +n.id);
    h += opts.map(o => `<div class="opt"><b>${esc(o.name)}</b>${(o.stats || []).map(x => '<br>' + esc(stripMarkup(x))).join('')}</div>`).join('');
  }
  if (n.variantEffects) h += n.variantEffects.map(v => `<div class="opt">${(v.stats || []).map(x => esc(stripMarkup(x))).join('<br>')}</div>`).join('');
  if (n.flavourText) h += `<div class="fl">${esc([].concat(n.flavourText).join(' '))}</div>`;
  const a = allocSet(n.id);
  let foot;
  if (a) foot = n.classStartIndex || n.isAscendancyStart ? 'Starting node' :
    `Allocated (${a === 'main' ? 'tree' : a === 'asc' ? 'ascendancy' : a === 'ws1' ? 'weapon set 1' : 'weapon set 2'}) · click to remove ${preview.remove.size} node(s)` +
    (n.isGenericAttribute ? ' · right-click to switch attribute' : '');
  else foot = preview.add.size ? `Click to allocate ${preview.add.size} point(s) into ${modeLabel(modeFor(n))}` : 'Not reachable from current allocation';
  h += `<div class="ft">${foot}</div>`;
  tip.innerHTML = h; tip.hidden = false;
  const r = cv.getBoundingClientRect();
  let tx = e.clientX - r.left + 18, ty = e.clientY - r.top + 18;
  if (tx + tip.offsetWidth > r.width) tx = e.clientX - r.left - tip.offsetWidth - 12;
  if (ty + tip.offsetHeight > r.height) ty = Math.max(4, r.height - tip.offsetHeight - 4);
  tip.style.left = tx + 'px'; tip.style.top = ty + 'px';
  draw();
}
function modeLabel(m) { return { main: 'the tree', ws1: 'weapon set 1', ws2: 'weapon set 2', asc: 'the ascendancy' }[m]; }
function hoverUpdate() {
  preview = { add: new Set(), remove: new Set() };
  if (!hover) return;
  if (allocSet(hover.id)) { if (!hover.classStartIndex && !hover.isAscendancyStart) preview.remove = removalSet(hover.id).gone; }
  else { const p = findPath(hover.id, modeFor(hover)); if (p) preview.add = new Set(p); }
}

let raf = 0;
function draw() { if (!raf) raf = requestAnimationFrame(render); }

function sprite(sheet, key, x, y, size) {
  const s = sheets[sheet]; if (!s) return false;
  const f = s.frames[key]; if (!f) return false;
  const fr = f.frame;
  const w = size ? size : fr.w / s.scale, h = size ? size * fr.h / fr.w : fr.h / s.scale;
  ctx.drawImage(s.img, fr.x, fr.y, fr.w, fr.h, x - w / 2, y - h / 2, w, h);
  return true;
}
function iconKey(n, active) {
  const t = n.kind === 'keystone' ? 'keystone' : (n.kind === 'notable' || n.kind === 'jewel') ? 'notable' : 'normal';
  const icon = shown(n).icon;
  const order = [t, 'notable', 'normal', 'keystone'];
  for (const p of order) {
    const sheet = active ? 'skills' : 'skills-disabled', k = p + (active ? 'Active:' : 'Inactive:') + icon;
    if (sheets[sheet].frames[k]) return [sheet, k];
  }
  return null;
}
function frameKey(n, state) { // state: Unallocated | CanAllocate | Allocated
  const asc = !!n.ascendancyId, oracle = n.unlockConstraint && n.unlockConstraint.ascendancy === 'Druid1';
  if (n.kind === 'ascStart') return 'frame:AscendancyStartNode';
  if (n.kind === 'keystone') return 'frame:KeystoneFrame' + state;
  if (n.kind === 'jewel') return 'frame:JewelFrame' + state;
  if (n.kind === 'notable') {
    if (asc) return (n.isMultipleChoice ? 'frame:AscendancyFrameMultichoice' : 'frame:AscendancyFrameNotable') + state;
    if (oracle) return 'frame:OracleFrameNotable' + state;
    if (n.isBlighted) return 'frame:BlightedNotableFrame' + state;
    return 'frame:NotableFrame' + state;
  }
  if (asc) return 'frame:AscendancyFrameNormal' + state;
  if (oracle) return 'frame:OracleFrame' + state;
  return { Unallocated: 'frame:PSSkillFrame', CanAllocate: 'frame:PSSkillFrameHighlighted', Allocated: 'frame:PSSkillFrameActive' }[state];
}
function setColor(a) { return a === 'ws1' ? COLORS.ws1 : a === 'ws2' ? COLORS.ws2 : COLORS.main; }

function render() {
  raf = 0;
  const d = devicePixelRatio || 1, W = cv.width, H = cv.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#0b0a08'; ctx.fillRect(0, 0, W, H);
  // background tile (screen-space pattern, scaled with zoom)
  const bg = sheets.background;
  if (bg) {
    if (!bg.pattern) bg.pattern = ctx.createPattern(bg.img, 'repeat');
    const sc = Math.max(V.z / bg.scale, 0.25) * d;
    bg.pattern.setTransform(new DOMMatrix([sc, 0, 0, sc, W / 2 - V.x * V.z * d, H / 2 - V.y * V.z * d]));
    ctx.globalAlpha = 0.6; ctx.fillStyle = bg.pattern; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1;
  }
  ctx.setTransform(V.z * d, 0, 0, V.z * d, W / 2 - V.x * V.z * d, H / 2 - V.y * V.z * d);
  const vx0 = V.x - W / 2 / d / V.z - 300, vx1 = V.x + W / 2 / d / V.z + 300;
  const vy0 = V.y - H / 2 / d / V.z - 300, vy1 = V.y + H / 2 / d / V.z + 300;
  const inView = n => n.wx > vx0 && n.wx < vx1 && n.wy > vy0 && n.wy < vy1;

  // centre: class art + ascendancy background + start ring
  const cname = T.classes[S.cls].name.toLowerCase(), cbg = sheets['background-' + cname];
  if (cbg) {
    const idx = S.asc && ascInfo[S.asc] && ascInfo[S.asc].bgIndex ? ascInfo[S.asc].bgIndex : 0;
    const key = Object.keys(cbg.frames).find(k => k.endsWith(':Class' + idx)) || Object.keys(cbg.frames)[0];
    ctx.globalAlpha = 0.85; sprite('background-' + cname, key, 0, 0); ctx.globalAlpha = 1;
  }
  sprite('group-background', 'startNode:MainCircle', 0, 0);

  // mastery patterns for groups with allocated neighbours
  for (const n of Object.values(N)) {
    if (n.kind !== 'mastery' || !n.activeEffectImage || !visible(n) || !inView(n)) continue;
    if ([...adj[n.id]].some(x => allocSet(x))) { ctx.globalAlpha = 0.7; sprite('mastery-effect-active', 'masteryEffectActive:' + n.activeEffectImage, n.wx, n.wy); ctx.globalAlpha = 1; }
  }

  // edges
  ctx.lineCap = 'round';
  const minW = 1.2 / V.z;
  const passes = [[], [], []]; // unallocated, preview, allocated
  for (const e of edges) {
    const a = N[e[0]], b = N[e[1]];
    if (!visible(a) || !visible(b) || (!inView(a) && !inView(b))) continue;
    if (a.kind === 'start' || b.kind === 'start') { if (a.id !== classStarts[S.cls] && b.id !== classStarts[S.cls]) continue; }
    if (a.hideConnection || b.hideConnection) continue;
    const sa = allocSet(a.id), sb = allocSet(b.id);
    if (sa && sb) passes[2].push([e, sa === 'main' || sa === 'asc' ? sb : sa]);
    else if ((preview.add.has(a.id) || sa) && (preview.add.has(b.id) || sb)) passes[1].push([e, 'path']);
    else passes[0].push([e, null]);
  }
  const strokeEdge = (e) => {
    const a = N[e[0]], b = N[e[1]];
    ctx.beginPath();
    if (e[2]) {
      const off = a.ascendancyId ? [ascInfo[a.ascendancyId].offX, ascInfo[a.ascendancyId].offY] : [0, 0];
      const cx = e[2][0] + off[0], cy = e[2][1] + off[1];
      const r = Math.hypot(a.wx - cx, a.wy - cy);
      const a1 = Math.atan2(a.wy - cy, a.wx - cx), a2 = Math.atan2(b.wy - cy, b.wx - cx);
      let dlt = a2 - a1; while (dlt > Math.PI) dlt -= 2 * Math.PI; while (dlt < -Math.PI) dlt += 2 * Math.PI;
      ctx.arc(cx, cy, r, a1, a1 + dlt, dlt < 0);
    } else { ctx.moveTo(a.wx, a.wy); ctx.lineTo(b.wx, b.wy); }
    ctx.stroke();
  };
  ctx.strokeStyle = COLORS.edge; ctx.lineWidth = Math.max(16, minW);
  for (const [e] of passes[0]) strokeEdge(e);
  ctx.strokeStyle = COLORS.path; ctx.lineWidth = Math.max(26, minW * 2);
  for (const [e] of passes[1]) strokeEdge(e);
  for (const [e, s] of passes[2]) {
    ctx.strokeStyle = s === 'ws1' ? COLORS.ws1 : s === 'ws2' ? COLORS.ws2 : COLORS.main;
    ctx.lineWidth = Math.max(26, minW * 2); strokeEdge(e);
  }
  if (preview.remove.size) {
    ctx.strokeStyle = COLORS.remove; ctx.lineWidth = Math.max(26, minW * 2);
    for (const e of edges) if (preview.remove.has(e[0]) && (preview.remove.has(e[1]) || allocSet(e[1])) || preview.remove.has(e[1]) && allocSet(e[0])) { if (visible(N[e[0]]) && visible(N[e[1]])) strokeEdge(e); }
  }

  // nodes
  const small = V.z < 0.06;
  const mode = S.mode;
  const src = sourcesFor(mode);
  for (const n of Object.values(N)) {
    if (!visible(n) || !inView(n) || n.kind === 'mastery') continue;
    if (n.kind === 'start') {
      const mine = n.id === classStarts[S.cls];
      ctx.beginPath(); ctx.arc(n.wx, n.wy, 90, 0, 7);
      ctx.fillStyle = mine ? '#e0b45c' : '#3a3326'; ctx.fill();
      continue;
    }
    const a = allocSet(n.id);
    let state = 'Unallocated';
    if (a) state = 'Allocated';
    else if (traversable(n) && [...adj[n.id]].some(x => (n.ascendancyId ? sourcesFor('asc') : src).has(x))) state = 'CanAllocate';
    const fk = frameKey(n, state);
    const fsheet = sheets.frame.frames[fk];
    const fsize = fsheet ? fsheet.frame.w / sheets.frame.scale : 100;
    if (small) {
      // cheap dots when zoomed out
      ctx.beginPath(); ctx.arc(n.wx, n.wy, Math.max(fsize / 2.4, 2.5 / V.z), 0, 7);
      ctx.fillStyle = a ? setColor(a) : n.kind === 'keystone' ? '#a07c48' : n.kind === 'notable' ? '#857150' : '#5b5142';
      ctx.fill();
    } else {
      const ik = iconKey(n, !!a);
      if (ik) {
        const f = sheets[ik[0]].frames[ik[1]].frame;
        const isz = f.w / sheets[ik[0]].scale * (n.ascendancyId && n.kind === 'normal' ? 1.25 : 1);
        ctx.save(); ctx.beginPath(); ctx.arc(n.wx, n.wy, isz / 2, 0, 7); ctx.clip();
        sprite(ik[0], ik[1], n.wx, n.wy, isz); ctx.restore();
      } else if (n.kind !== 'ascStart') {
        ctx.beginPath(); ctx.arc(n.wx, n.wy, fsize * 0.33, 0, 7); ctx.fillStyle = a ? '#5a4a2a' : '#22201a'; ctx.fill();
      }
      sprite('frame', fk, n.wx, n.wy);
    }
    // overlays
    const ring = (col, w, r) => { ctx.beginPath(); ctx.arc(n.wx, n.wy, r, 0, 7); ctx.strokeStyle = col; ctx.lineWidth = w; ctx.stroke(); };
    const rr = fsize / 2 + 6;
    if (a === 'ws1' || a === 'ws2') ring(setColor(a), Math.max(10, 2 / V.z), rr);
    if (preview.add.has(n.id)) ring(COLORS.path, Math.max(10, 2 / V.z), rr);
    if (preview.remove.has(n.id)) ring(COLORS.remove, Math.max(10, 2 / V.z), rr);
    if (searchHits.has(n.id)) ring('#00e5ff', Math.max(14, 3 / V.z), rr + 16 / Math.min(1, V.z * 4));
    if (n.isGenericAttribute && a && S.attrChoice[n.id] && !small) {
      ctx.fillStyle = { str: '#e07060', dex: '#7cd07c', int: '#70a0f0' }[S.attrChoice[n.id]];
      ctx.font = 'bold 34px Segoe UI'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(S.attrChoice[n.id][0].toUpperCase(), n.wx, n.wy + 62);
    }
  }
  if (hover && !small) { ctx.beginPath(); ctx.arc(hover.wx, hover.wy, RADIUS[hover.kind] + 14, 0, 7); ctx.strokeStyle = '#fff'; ctx.lineWidth = 6; ctx.stroke(); }
}

init().catch(err => { console.error(err); $('#loading').textContent = 'Failed to load tree: ' + err.message + ' (serve this folder over http, see README)'; });
