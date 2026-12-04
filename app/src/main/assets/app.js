{
  'use strict';
  const TB = window.TB;
  const N = window.Native;
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // ---------- native bridge ----------
  const cbs = {};
  let cid = 0;
  window.__cb = (id, json) => { const f = cbs[id]; delete cbs[id]; if (f) f(JSON.parse(json)); };
  function call(m, ...args) {
    return new Promise(res => {
      if (!N) { res({ ok: false, error: 'Open this inside the Thesis Bridge app.' }); return; }
      const id = ++cid; cbs[id] = res; N[m](...args, id);
    });
  }
  const pref = k => { try { return N ? N.getPref(k) : localStorage.getItem(k) || ''; } catch (e) { return ''; } };
  const setPref = (k, v) => { try { N ? N.setPref(k, v) : localStorage.setItem(k, v); } catch (e) { /* ignore */ } };

  // ---------- settings + cache ----------
  const S = Object.assign({ key: '', uid: '', user: '', coll: '', collName: '', base: 'pages/', meanings: {}, style: 'chicago-note-bibliography' },
    (() => { try { return JSON.parse(pref('settings') || '{}'); } catch (e) { return {}; } })());
  const saveS = () => setPref('settings', JSON.stringify(S));

  const blankCache = coll => ({ coll, version: 0, sources: {}, attToSrc: {}, annToSrc: {}, noteToSrc: {}, written: {}, cites: {}, synced: '' });
  let C = (() => { try { return JSON.parse((N && N.loadData('cache.json')) || 'null'); } catch (e) { return null; } })() || blankCache(S.coll);
  const saveC = () => { if (N) N.saveData('cache.json', JSON.stringify(C)); };

  // ---------- small UI helpers ----------
  function status(el, msg, kind) { const e = $(el); e.textContent = msg || ''; e.className = 'status' + (kind ? ' ' + kind : ''); }
  function busy(btns, on) { for (const b of btns) $(b).disabled = on; }
  function showTab(name) {
    for (const b of $$('nav button')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
    for (const s of $$('main > section')) s.hidden = s.id !== 'tab-' + name;
    setPref('tab', name);
  }
  for (const b of $$('nav button')) b.addEventListener('click', () => showTab(b.dataset.tab));
  const meaning = hex => S.meanings[hex] || TB.PALETTE.find(p => p[0] === hex)[2];

  // ---------- Zotero Web API ----------
  let backoffUntil = 0;
  async function z(path, params) {
    const qs = new URLSearchParams(params || {}).toString();
    const url = 'https://api.zotero.org' + path + (qs ? '?' + qs : '');
    for (let attempt = 0; attempt < 6; attempt++) {
      if (backoffUntil > Date.now()) await sleep(backoffUntil - Date.now());
      const r = await call('http', url, JSON.stringify({ 'Zotero-API-Version': '3', 'Zotero-API-Key': S.key }));
      if (!r.ok) throw new Error('No connection to Zotero (' + r.error + '). Check your internet.');
      if (r.headers.Backoff) backoffUntil = Date.now() + (+r.headers.Backoff) * 1000;
      if (r.status === 429 || r.status === 503) {
        const ra = +(r.headers['Retry-After'] || 0);
        await sleep(ra ? ra * 1000 : 2 ** attempt * 1000);
        continue;
      }
      if (r.status === 403) throw new Error('Zotero refused the key. Make sure it allows library and notes access.');
      if (r.status >= 400) throw new Error('Zotero error ' + r.status + ': ' + String(r.body).slice(0, 160));
      return r;
    }
    throw new Error('Zotero is busy. Try again in a minute.');
  }
  async function zAll(path, params) {
    let start = 0, version = 0;
    const items = [];
    for (;;) {
      const r = await z(path, Object.assign({}, params, { limit: 100, start }));
      if (!version) version = +(r.headers['Last-Modified-Version'] || 0);
      const arr = JSON.parse(r.body);
      items.push(...arr);
      start += arr.length;
      const total = +(r.headers['Total-Results'] || start);
      if (!arr.length || start >= total) return { items, version };
    }
  }
  async function mapLimit(arr, n, fn) {
    let i = 0;
    const run = async () => { while (i < arr.length) { const k = i++; await fn(arr[k], k); } };
    await Promise.all(Array.from({ length: Math.min(n, arr.length) }, run));
  }
  const chunks = (a, n) => { const o = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };
  function htmlToText(html) {
    const d = new DOMParser().parseFromString(String(html || ''), 'text/html');
    d.querySelectorAll('br').forEach(b => b.replaceWith('\n'));
    d.querySelectorAll('p,div,li,h1,h2,h3,h4,h5,h6,blockquote').forEach(e => e.append('\n'));
    return (d.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
  }
  // Keeps only italics and bold from Zotero's formatted citations (titles stay italic).
  function safeInline(node) {
    let out = '';
    for (const n of node.childNodes) {
      if (n.nodeType === 3) out += esc(n.textContent);
      else if (n.nodeType === 1) {
        const t = n.tagName.toLowerCase();
        const inner = safeInline(n);
        const st = (n.getAttribute('style') || '').toLowerCase();
        if (t === 'i' || t === 'em' || st.includes('italic')) out += '<i>' + inner + '</i>';
        else if (t === 'b' || t === 'strong') out += '<b>' + inner + '</b>';
        else out += inner;
      }
    }
    return out;
  }

  // ---------- Setup ----------
  $('#key').value = S.key;
  $('#style').value = S.style;
  $('#style').addEventListener('change', () => { S.style = $('#style').value; saveS(); });

  function renderSwatches() {
    $('#swatches').innerHTML = TB.PALETTE.map(([hex, name]) =>
      '<div class="sw"><span style="background:' + hex + '"></span><input type="text" data-hex="' + hex + '" aria-label="' + name + ' means" value="' + esc(meaning(hex)) + '"></div>').join('');
    for (const i of $$('#swatches input')) i.addEventListener('change', () => { S.meanings[i.dataset.hex] = i.value.trim() || TB.PALETTE.find(p => p[0] === i.dataset.hex)[2]; saveS(); });
  }
  renderSwatches();

  function connLine() {
    if (S.uid) status('#connStatus', 'Connected as ' + (S.user || 'user') + ' (library ' + S.uid + ').', 'good');
  }
  connLine();

  async function loadCollections() {
    const sel = $('#coll');
    sel.innerHTML = '<option value="">Loading…</option>';
    const { items } = await zAll('/users/' + S.uid + '/collections');
    const byKey = Object.fromEntries(items.map(c => [c.key, c.data]));
    const path = c => { const p = []; let d = c; let guard = 0; while (d && guard++ < 20) { p.unshift(d.name); d = d.parentCollection ? byKey[d.parentCollection] : null; } return p.join(' › '); };
    const opts = items.map(c => ({ key: c.key, name: path(c.data) })).sort((a, b) => a.name.localeCompare(b.name));
    sel.innerHTML = '<option value="">Choose…</option>' + opts.map(o => '<option value="' + esc(o.key) + '"' + (o.key === S.coll ? ' selected' : '') + '>' + esc(o.name) + '</option>').join('');
    if (!opts.length) sel.innerHTML = '<option value="">No collections — make one in Zotero</option>';
  }
  if (S.coll) $('#coll').innerHTML = '<option value="' + esc(S.coll) + '">' + esc(S.collName || 'Saved collection') + '</option>';

  $('#connect').addEventListener('click', async () => {
    S.key = $('#key').value.trim();
    if (!S.key) { status('#connStatus', 'Paste your key first.', 'err'); return; }
    busy(['#connect'], true);
    status('#connStatus', 'Checking key…');
    try {
      const r = await z('/keys/current');
      const k = JSON.parse(r.body);
      S.uid = String(k.userID); S.user = k.username || '';
      saveS(); connLine();
      await loadCollections();
    } catch (e) { status('#connStatus', e.message, 'err'); }
    busy(['#connect'], false);
  });
  $('#reloadColl').addEventListener('click', () => { if (S.uid) loadCollections().catch(e => status('#connStatus', e.message, 'err')); });
  $('#coll').addEventListener('change', () => {
    const o = $('#coll').selectedOptions[0];
    S.coll = $('#coll').value; S.collName = o ? o.textContent : '';
    saveS();
  });

  async function checkFolder() {
    const name = N ? N.folderName() : '';
    if (!name) { status('#folderStatus', 'No folder chosen yet.'); return; }
    const r = await call('listDir', '');
    if (!r.ok) { status('#folderStatus', r.error, 'err'); return; }
    const hasPages = r.items.some(i => i.dir && i.name === 'pages');
    if (hasPages) { S.base = 'pages/'; status('#folderStatus', 'Using ' + name + ' ✓ (found pages and journals)', 'good'); }
    else if (/(^|\/|:)pages$/.test(name)) { S.base = ''; status('#folderStatus', 'Using ' + name + ' ✓', 'good'); }
    else { S.base = 'pages/'; status('#folderStatus', 'Using ' + name + '. No “pages” folder here yet — one will be made. Is this your Logseq graph folder?'); }
    saveS();
  }
  $('#pick').addEventListener('click', async () => {
    const r = await call('pickFolder');
    if (!r.ok) { status('#folderStatus', r.error, 'err'); return; }
    await checkFolder();
  });
  checkFolder();

  // ---------- Sources: sync ----------
  function setBar(f) { $('#syncBar').style.width = Math.round(f * 100) + '%'; }

  async function fetchSource(top) {
    const d = top.data, m = top.meta || {};
    const src = {
      key: top.key, title: d.title || '(untitled)', creator: m.creatorSummary || '',
      year: TB.yearOf(m.parsedDate || d.date), annots: [], notes: [],
    };
    let atts = [];
    if (d.itemType === 'attachment') atts = [top];
    else {
      const kids = (await zAll('/users/' + S.uid + '/items/' + top.key + '/children')).items;
      atts = kids.filter(k => k.data.itemType === 'attachment');
      for (const n of kids.filter(k => k.data.itemType === 'note')) {
        src.notes.push({ key: n.key, text: htmlToText(n.data.note) });
        C.noteToSrc[n.key] = top.key;
      }
    }
    for (const a of atts) {
      C.attToSrc[a.key] = top.key;
      if (!/pdf|epub|html/i.test(a.data.contentType || '')) continue;
      const an = (await zAll('/users/' + S.uid + '/items/' + a.key + '/children')).items.filter(x => x.data.itemType === 'annotation');
      for (const x of an) {
        const D = x.data;
        C.annToSrc[x.key] = top.key;
        src.annots.push({
          key: x.key, type: D.annotationType, text: D.annotationText || '', comment: D.annotationComment || '',
          color: D.annotationColor || '#ffd400', page: D.annotationPageLabel || '', sort: D.annotationSortIndex || '', att: a.key,
        });
      }
    }
    src.annots.sort((a, b) => a.att === b.att ? (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0) : (a.att < b.att ? -1 : 1));
    C.sources[top.key] = src;
  }

  async function sync() {
    if (!S.key || !S.uid) throw new Error('Connect Zotero in Setup first.');
    if (!S.coll) throw new Error('Choose your thesis collection in Setup first.');
    if (C.coll !== S.coll) C = blankCache(S.coll);
    status('#syncStatus', 'Reading your collection…'); setBar(0.03);
    const { items, version } = await zAll('/users/' + S.uid + '/collections/' + S.coll + '/items/top');
    const tops = items.filter(i => i.data.itemType !== 'note' && i.data.itemType !== 'annotation');
    const topByKey = Object.fromEntries(tops.map(t => [t.key, t]));
    for (const k of Object.keys(C.sources)) if (!topByKey[k]) delete C.sources[k];

    const affected = new Set(tops.filter(t => !C.sources[t.key]).map(t => t.key));
    if (C.version) {
      status('#syncStatus', 'Looking for new annotations…');
      const changed = Object.keys(JSON.parse((await z('/users/' + S.uid + '/items', { since: C.version, format: 'versions' })).body));
      const deleted = (JSON.parse((await z('/users/' + S.uid + '/deleted', { since: C.version })).body).items) || [];
      const known = k => C.attToSrc[k] || C.annToSrc[k] || C.noteToSrc[k] || (topByKey[k] ? k : null);
      const unknown = [];
      for (const k of changed.concat(deleted)) { const s = known(k); if (s) affected.add(s); else if (changed.includes(k)) unknown.push(k); }
      const parentOf = {};
      for (const ch of chunks(unknown, 50)) {
        const r = await z('/users/' + S.uid + '/items', { itemKey: ch.join(',') });
        for (const it of JSON.parse(r.body)) if (it.data.parentItem) parentOf[it.key] = it.data.parentItem;
      }
      for (const k of unknown) {
        let p = parentOf[k], hops = 0;
        while (p && hops++ < 3) {
          const s = known(p);
          if (s) { affected.add(s); break; }
          p = parentOf[p];
        }
      }
    } else for (const t of tops) affected.add(t.key);

    const list = [...affected].filter(k => topByKey[k]);
    let done = 0;
    await mapLimit(list, 3, async k => {
      await fetchSource(topByKey[k]);
      done++;
      setBar(0.05 + 0.85 * done / list.length);
      status('#syncStatus', 'Fetching annotations… ' + done + ' of ' + list.length + ' changed sources');
    });
    C.version = version || C.version;
    C.synced = new Date().toLocaleString();
    saveC();
    renderSources();
    return list.length;
  }

  async function writePages(force) {
    if (!N || !N.folderName()) throw new Error('Choose your Logseq folder in Setup first.');
    const srcs = Object.values(C.sources).filter(s => s.annots.length || s.notes.length);
    let wrote = 0, i = 0;
    for (const s of srcs) {
      const md = TB.pageMd(s, S.uid, Object.fromEntries(TB.PALETTE.map(p => [p[0], meaning(p[0])])));
      const h = TB.hash(md);
      i++;
      if (!force && C.written[s.key] === h) continue;
      status('#syncStatus', 'Writing Logseq pages… ' + i + ' of ' + srcs.length);
      const r = await call('writeFile', S.base + 'source-' + s.key + '.md', md);
      if (!r.ok) throw new Error('Could not write to Logseq: ' + r.error);
      C.written[s.key] = h; wrote++;
      setBar(0.9 + 0.1 * i / srcs.length);
    }
    saveC();
    return { wrote, total: srcs.length };
  }

  async function runSync(write, force) {
    busy(['#syncWrite', '#syncOnly'], true);
    try {
      const changed = force ? 0 : await sync();
      let msg = force ? '' : (changed ? changed + ' source(s) updated from Zotero.' : 'Zotero: nothing new.');
      if (write) {
        const w = await writePages(force);
        msg += (msg ? ' ' : '') + 'Logseq: ' + w.wrote + ' page(s) written, ' + (w.total - w.wrote) + ' unchanged.';
      }
      setBar(1);
      status('#syncStatus', msg, 'good');
    } catch (e) { status('#syncStatus', e.message, 'err'); setBar(0); }
    busy(['#syncWrite', '#syncOnly'], false);
  }
  $('#syncWrite').addEventListener('click', () => runSync(true, false));
  $('#syncOnly').addEventListener('click', () => runSync(false, false));
  $('#rewriteAll').addEventListener('click', () => runSync(true, true));

  function renderSources() {
    const srcs = Object.values(C.sources).sort((a, b) => (a.creator + a.year).localeCompare(b.creator + b.year));
    const nA = srcs.reduce((n, s) => n + s.annots.length, 0);
    $('#srcHead').textContent = srcs.length ? srcs.length + ' sources · ' + nA + ' annotations' : 'Sources';
    if (C.synced) $('#srcHead').textContent += ' · synced ' + C.synced;
    if (!srcs.length) { $('#srcList').innerHTML = '<div class="empty">Nothing synced yet.</div>'; return; }
    $('#srcList').innerHTML = srcs.map(s => {
      const groups = TB.PALETTE.map(([hex]) => [hex, s.annots.filter(a => TB.nearestColour(a.color) === hex)]).filter(g => g[1].length);
      return '<details class="src"><summary><span class="t">' + esc(s.creator || 'Anon.') + ' ' + esc(s.year) + ' — ' + esc(s.title) + '</span><span class="n">' + s.annots.length + (s.annots.length === 1 ? ' highlight' : ' highlights') + '</span></summary>' +
        groups.map(([hex, list]) => '<div class="grp"><span style="background:' + hex + '"></span>' + esc(meaning(hex)) + '</div>' +
          list.map(a => '<div class="q">' + (a.text ? '“' + esc(a.text) + '”' : '<i>' + esc(a.type) + '</i>') + (a.page ? ' <small>p. ' + esc(a.page) + '</small>' : '') +
            (a.comment ? '<span class="c">' + esc(a.comment) + '</span>' : '') + '</div>').join('')).join('') +
        (s.notes.length ? '<div class="grp">Zotero notes: ' + s.notes.length + '</div>' : '') + '</details>';
    }).join('');
  }
  renderSources();

  // ---------- Draft ----------
  let PAGES = [], IDX = {}, SCENES = [];
  async function loadPages() {
    status('#draftStatus', 'Reading Logseq pages…');
    const r = await call('readDir', S.base);
    if (!r.ok) throw new Error(r.error);
    PAGES = r.files.map(f => {
      const props = TB.parseBlocks(f.text).props;
      return { file: f.name, text: f.text, title: props.title || TB.fileToName(f.name), source: (props.tags || '').includes('thesis-source') };
    }).sort((a, b) => (a.source - b.source) || a.title.localeCompare(b.title));
    IDX = TB.buildIndex(PAGES);
    fillPageSelect();
    status('#draftStatus', PAGES.length + ' pages loaded.', 'good');
  }
  function fillPageSelect() {
    const f = $('#pageFilter').value.trim().toLowerCase();
    const keep = pref('draftPage');
    const list = PAGES.filter(p => !f || p.title.toLowerCase().includes(f)).slice(0, 300);
    $('#page').innerHTML = list.length
      ? list.map(p => '<option value="' + esc(p.file) + '"' + (p.file === keep ? ' selected' : '') + '>' + esc(p.title) + (p.source ? ' (source)' : '') + '</option>').join('')
      : '<option value="">No matching pages</option>';
  }
  $('#pageFilter').addEventListener('input', fillPageSelect);
  $('#page').addEventListener('change', () => setPref('draftPage', $('#page').value));
  $('#loadPages').addEventListener('click', () => loadPages().catch(e => status('#draftStatus', e.message, 'err')));

  const isNoteStyle = st => /note|fullnote/.test(st);
  async function ensureCites(keys) {
    const st = S.style;
    C.cites[st] = C.cites[st] || {};
    const need = keys.filter(k => !C.cites[st][k]);
    for (const ch of chunks(need, 50)) {
      const r = await z('/users/' + S.uid + '/items', { itemKey: ch.join(','), include: 'citation,data', style: st });
      for (const it of JSON.parse(r.body)) {
        C.cites[st][it.key] = {
          full: htmlToText(it.citation).replace(/\s+/g, ' ').trim(),
          short: TB.shortNote((it.meta && it.meta.creatorSummary) || '', it.data.title || ''),
        };
      }
    }
    saveC();
    return C.cites[st];
  }

  async function makeScenes() {
    if (!PAGES.length) await loadPages();
    const page = PAGES.find(p => p.file === $('#page').value);
    if (!page) throw new Error('Choose an outline page.');
    let scenes = TB.scenesFor(page, IDX);
    const mode = ($$('input[name=cmode]').find(i => i.checked) || {}).value;
    if (mode === 'format') {
      if (!S.uid) throw new Error('Connect Zotero in Setup to format citations.');
      status('#draftStatus', 'Getting citations from Zotero…');
      const keys = TB.markerKeys(scenes.map(TB.sceneText).join('\n'));
      const cites = await ensureCites(keys);
      scenes = TB.formatCitations(scenes, cites, isNoteStyle(S.style));
    }
    SCENES = scenes;
    $('#scenes').innerHTML = scenes.map((sc, i) =>
      '<div class="scene"><h3>' + esc(sc.title || 'Scene ' + (i + 1)) + '</h3><pre>' + esc(sc.paras.join('\n\n') + (sc.notes && sc.notes.length ? '\n\nNotes\n' + sc.notes.join('\n') : '')) + '</pre>' +
      '<div class="row"><button class="btn main" data-copy="' + i + '">Copy</button><button class="btn" data-share="' + i + '">Send to…</button></div></div>').join('');
    $('#copyAll').disabled = !scenes.length;
    status('#draftStatus', scenes.length + ' scene(s) ready. Copy one, then paste it into Novelist.', 'good');
  }
  $('#makeScenes').addEventListener('click', () => makeScenes().catch(e => status('#draftStatus', e.message, 'err')));
  $('#scenes').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.copy) {
      if (N) N.copy(TB.sceneText(SCENES[+b.dataset.copy]), '');
      b.textContent = 'Copied ✓';
      setTimeout(() => { b.textContent = 'Copy'; }, 1800);
    }
    if (b.dataset.share && N) { const sc = SCENES[+b.dataset.share]; N.share(sc.title, TB.sceneText(sc)); }
  });
  $('#copyAll').addEventListener('click', () => {
    if (N) N.copy(SCENES.map(TB.sceneText).join('\n\n\n'), '');
    status('#draftStatus', 'All scenes copied.', 'good');
  });

  // ---------- Bibliography ----------
  let BIB = [];
  async function makeBib() {
    if (!S.uid) throw new Error('Connect Zotero in Setup first.');
    let keys;
    if ($('#bibFrom').value === 'draft') {
      if (!PAGES.length) await loadPages();
      const page = PAGES.find(p => p.file === $('#page').value);
      if (!page) throw new Error('Choose an outline page in Draft first.');
      keys = TB.markerKeys(TB.scenesFor(page, IDX).map(TB.sceneText).join('\n'));
      if (!keys.length) throw new Error('That page has no Zotero citations yet.');
    } else {
      if (!S.coll) throw new Error('Choose your thesis collection in Setup first.');
      const r = await z('/users/' + S.uid + '/collections/' + S.coll + '/items/top', { format: 'keys' });
      keys = r.body.split('\n').map(s => s.trim()).filter(Boolean);
    }
    status('#bibStatus', 'Formatting ' + keys.length + ' source(s)…');
    const entries = [];
    for (const ch of chunks(keys, 50)) {
      const r = await z('/users/' + S.uid + '/items', { itemKey: ch.join(','), format: 'bib', style: S.style });
      const d = new DOMParser().parseFromString(r.body, 'text/html');
      for (const e of d.querySelectorAll('.csl-entry')) entries.push({ html: safeInline(e).trim(), text: (e.textContent || '').replace(/\s+/g, ' ').trim() });
    }
    entries.sort((a, b) => a.text.localeCompare(b.text));
    BIB = entries;
    $('#bibOut').hidden = !entries.length;
    $('#bibOut').innerHTML = '<h2 style="margin-bottom:12px">Bibliography</h2>' + entries.map(e => '<p>' + e.html + '</p>').join('');
    busy(['#copyBib', '#shareBib'], !entries.length);
    status('#bibStatus', entries.length + ' entries. “Copy” keeps italics when pasted into WPS Office.', 'good');
  }
  $('#makeBib').addEventListener('click', () => makeBib().catch(e => status('#bibStatus', e.message, 'err')));
  $('#copyBib').addEventListener('click', () => {
    if (N) N.copy(BIB.map(e => e.text).join('\n'), BIB.map(e => '<p>' + e.html + '</p>').join(''));
    status('#bibStatus', 'Bibliography copied.', 'good');
  });
  $('#shareBib').addEventListener('click', () => { if (N) N.share('Bibliography', BIB.map(e => e.text).join('\n\n')); });

  // ---------- start ----------
  if (!N) status('#connStatus', 'This screen only works inside the Thesis Bridge app.', 'err');
  showTab(pref('tab') || (S.uid && S.coll ? 'sources' : 'setup'));
  if (S.uid && !S.coll) loadCollections().catch(() => {});
}
