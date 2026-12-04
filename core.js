// Thesis Bridge — pure logic (no screen code). Also loaded by tests in Node.
(function (root) {
  'use strict';

  // Zotero's highlight colours, with default meanings the student can rename in Setup.
  const PALETTE = [
    ['#ffd400', 'Yellow', 'Claim'],
    ['#ff6666', 'Red', 'Objection'],
    ['#5fb236', 'Green', 'Definition'],
    ['#2ea8e5', 'Blue', 'My response'],
    ['#a28ae5', 'Purple', 'To cite'],
    ['#e56eee', 'Magenta', 'Question'],
    ['#f19837', 'Orange', 'Example'],
    ['#aaaaaa', 'Gray', 'Other'],
  ];

  function rgb(hex) {
    const h = String(hex || '').replace('#', '');
    if (!/^[0-9a-f]{6}$/i.test(h)) return [255, 212, 0];
    return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
  }

  // Rectoly and other readers may use slightly different colours: snap to the nearest Zotero colour.
  function nearestColour(hex) {
    const c = rgb(hex);
    let best = PALETTE[0][0], bd = Infinity;
    for (const [p] of PALETTE) {
      const q = rgb(p);
      const d = (c[0] - q[0]) ** 2 + (c[1] - q[1]) ** 2 + (c[2] - q[2]) ** 2;
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  function h32(str, seed) {
    let h = (seed ^ 0x811c9dc5) >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  // Same annotation → same Logseq block id, so block references survive every re-sync.
  function uuidFor(key) {
    const k = 'thesis-bridge:' + key;
    const x = h32(k, 1) + h32(k, 2) + h32(k, 3) + h32(k, 4);
    return x.slice(0, 8) + '-' + x.slice(8, 12) + '-4' + x.slice(13, 16) + '-' +
      '89ab'[parseInt(x[16], 16) & 3] + x.slice(17, 20) + '-' + x.slice(20, 32);
  }

  function hash(s) { return h32(s, 7) + h32(s, 11); }

  function yearOf(s) { const m = String(s || '').match(/\d{4}/); return m ? m[0] : 'n.d.'; }

  const oneLine = s => String(s || '').replace(/\s+/g, ' ').trim();
  const noMarkup = s => oneLine(s).replace(/[[\]#{}|]/g, '').replace(/::/g, ':');

  function shortTitle(t, words) {
    const main = oneLine(t).split(/[:.?!]\s/)[0];
    const w = main.split(' ');
    return w.length > words ? w.slice(0, words).join(' ') + '…' : main;
  }

  // Scannable Cite marker, understood by Zotero's RTF/ODF Scan on a computer later.
  function marker(src, uid, loc) {
    return '{ | ' + noMarkup(src.creator || 'Anon.') + ', (' + src.year + ') |' +
      (loc ? 'p. ' + noMarkup(loc) : '') + ' | |zu:' + uid + ':' + src.key + '}';
  }

  function contLines(text, indent) {
    // Extra lines of a block are indented two spaces past the dash.
    return String(text || '').replace(/::/g, ':').split(/\r?\n/).map(l => l.trim()).filter(Boolean)
      .map(l => indent + '  ' + l);
  }

  function pageTitle(src) {
    return noMarkup(src.creator || 'Anon.') + ' ' + src.year + ' · ' + noMarkup(shortTitle(src.title, 8));
  }

  // One Logseq page per source: highlights grouped by what the colour means to the student.
  function pageMd(src, uid, meanings) {
    const L = [];
    L.push('title:: ' + pageTitle(src));
    L.push('tags:: thesis-source');
    L.push('author:: ' + noMarkup(src.creator || 'Anon.'));
    L.push('year:: ' + src.year);
    L.push('full-title:: ' + noMarkup(src.title));
    L.push('zotero-key:: `' + src.key + '`');
    L.push('cite:: `' + marker(src, uid, '') + '`');
    L.push('');
    L.push('- *Made by Thesis Bridge and rewritten on every sync. Do your thinking on your own pages and link here with block references.*');

    const groups = new Map(PALETTE.map(p => [p[0], []]));
    for (const a of src.annots || []) groups.get(nearestColour(a.color)).push(a);

    for (const [hex, , def] of PALETTE) {
      const list = groups.get(hex);
      if (!list.length) continue;
      L.push('- ## ' + noMarkup((meanings && meanings[hex]) || def));
      for (const a of list) {
        const p = a.page ? ' (p. ' + noMarkup(a.page) + ')' : '';
        let first;
        if (a.type === 'note') first = 'Note' + p + ':';
        else if (a.type === 'ink' || a.type === 'image') first = '[' + (a.type === 'ink' ? 'Handwriting' : 'Image area') + p + ']';
        else first = '“' + oneLine(a.text).replace(/::/g, ':') + '”' + p;
        L.push('\t- ' + first);
        L.push('\t  id:: ' + uuidFor(a.key));
        L.push('\t  cite:: `' + marker(src, uid, a.page) + '`');
        const com = contLines(a.comment, '');
        if (com.length) {
          L.push('\t\t- ' + com[0].trim());
          for (const l of com.slice(1)) L.push('\t\t' + l);
        }
      }
    }

    if (src.notes && src.notes.length) {
      L.push('- ## Zotero notes');
      for (const n of src.notes) {
        const paras = String(n.text || '').split(/\n\s*\n|\n/).map(oneLine).filter(Boolean);
        if (!paras.length) continue;
        L.push('\t- ' + paras[0].replace(/::/g, ':'));
        for (const p of paras.slice(1)) L.push('\t\t- ' + p.replace(/::/g, ':'));
      }
    }
    return L.join('\n') + '\n';
  }

  // ---------- reading Logseq pages ----------

  function parseBlocks(md) {
    const lines = String(md || '').replace(/\r/g, '').split('\n');
    const props = {};
    const top = [];
    const stack = [];
    let cur = null;
    let inCode = false;
    for (const ln of lines) {
      const m = !inCode && ln.match(/^([\t ]*)-(?: (.*)|$)/);
      if (m) {
        const ws = m[1];
        const level = (ws.match(/\t/g) || []).length + Math.floor((ws.match(/ /g) || []).length / 2);
        cur = { text: m[2] || '', props: {}, children: [], level };
        while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
        if (stack.length) stack[stack.length - 1].children.push(cur); else top.push(cur);
        stack.push(cur);
        if (/^\s*```/.test(cur.text)) inCode = true;
        continue;
      }
      if (/^\s*```/.test(ln)) inCode = !inCode;
      const p = !inCode && ln.match(/^\s*([A-Za-z0-9_.-]+):: ?(.*)$/);
      if (p) { (cur ? cur.props : props)[p[1].toLowerCase()] = p[2].trim(); continue; }
      if (cur && ln.trim()) cur.text += '\n' + ln.trim();
    }
    return { props, blocks: top };
  }

  function fileToName(file) {
    let n = file.replace(/\.md$/i, '').replace(/___/g, '/');
    try { n = decodeURIComponent(n); } catch (e) { /* keep */ }
    return n;
  }

  function buildIndex(pages) {
    const idx = {};
    const walk = bs => { for (const b of bs) { if (b.props.id) idx[b.props.id.toLowerCase()] = b; walk(b.children); } };
    for (const p of pages) walk(parseBlocks(p.text).blocks);
    return idx;
  }

  const stripTicks = s => String(s || '').replace(/^`|`$/g, '').trim();

  function cleanMd(t) {
    return String(t)
      .replace(/^(TODO|DONE|LATER|NOW|DOING|WAITING|CANCELED) /, '')
      .replace(/^#{1,6} /, '')
      .replace(/#\[\[([^\]]+)\]\]/g, '$1')
      .replace(/\[\[([^\]]+)\]\]/g, '$1')
      .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\^\^([^^]+)\^\^/g, '$1')
      .replace(/`(\{[^`]*\})`/g, '$1')
      .trim();
  }

  function renderBlock(b, idx, seen) {
    seen = seen || new Set();
    const ref = (m, id) => {
      const k = id.toLowerCase();
      const r = idx[k];
      if (!r || seen.has(k)) return '[missing quote]';
      seen.add(k);
      const out = renderBlock(r, idx, seen);
      seen.delete(k);
      return out;
    };
    let t = String(b.text || '')
      .replace(/\{\{embed \(\(([0-9a-fA-F-]{36})\)\)\}\}/g, ref)
      .replace(/\(\(([0-9a-fA-F-]{36})\)\)/g, ref);
    t = cleanMd(t);
    if (b.props.cite) t += ' ' + stripTicks(b.props.cite);
    return t;
  }

  function flatten(children, idx) {
    const out = [];
    for (const c of children) {
      const t = renderBlock(c, idx);
      if (t) out.push(t);
      out.push(...flatten(c.children, idx));
    }
    return out;
  }

  // Each top-level bullet of an outline page becomes one scene for Novelist.
  function scenesFor(page, idx) {
    const blocks = parseBlocks(page.text).blocks.filter(b => b.text.trim() || b.children.length);
    if (!blocks.some(b => b.children.length)) {
      return [{ title: page.title, paras: blocks.map(b => renderBlock(b, idx)).filter(Boolean) }];
    }
    return blocks.map(b => ({ title: renderBlock(b, idx), paras: flatten(b.children, idx) }));
  }

  const MARK = /\{([^{}|]*)\|([^{}|]*)\|([^{}|]*)\|([^{}|]*)\|zu:(\d+):([A-Z0-9]{8})\}/g;

  function markerKeys(text) {
    const out = new Set();
    for (const m of String(text).matchAll(MARK)) out.add(m[6]);
    return [...out];
  }

  const cleanLoc = l => String(l || '').trim().replace(/^pp?\.\s*/i, '');

  // Turns markers into [1] numbers + Chicago-style notes (full first, short after),
  // or into in-text (Author Year, page) when the chosen style is author-date.
  function formatCitations(scenes, cites, noteStyle) {
    const seen = new Set();
    let n = 0;
    return scenes.map(sc => {
      const notes = [];
      const conv = text => text.replace(MARK, (m, pre, au, loc, suf, uid, key) => {
        const L = cleanLoc(loc), c = cites[key];
        pre = pre.trim(); suf = suf.trim();
        if (!noteStyle) {
          if (c && /\)$/.test(c.full)) return c.full.replace(/\)$/, (L ? ', ' + L : '') + ')');
          return '(' + au.replace(/[(),]/g, ' ').replace(/\s+/g, ' ').trim() + (L ? ', ' + L : '') + ')';
        }
        n++;
        let body;
        if (!c) body = au.trim() + (L ? ', ' + L : '');
        else if (!seen.has(key)) { seen.add(key); body = c.full.replace(/\.\s*$/, '') + (L ? ', ' + L : ''); }
        else body = c.short + (L ? ', ' + L : '');
        notes.push(n + '. ' + (pre ? pre + ' ' : '') + body + (suf ? ' ' + suf : '') + '.');
        return '[' + n + ']';
      });
      return { title: conv(sc.title), paras: sc.paras.map(conv), notes };
    });
  }

  function shortNote(creator, title) {
    return (creator || 'Anon.') + ', ' + shortTitle(title, 4).replace(/…$/, '');
  }

  function sceneText(sc) {
    let t = sc.title + '\n\n' + sc.paras.join('\n\n');
    if (sc.notes && sc.notes.length) t += '\n\nNotes\n' + sc.notes.join('\n');
    return t.trim();
  }

  root.TB = {
    PALETTE, nearestColour, uuidFor, hash, yearOf, shortTitle, marker, pageTitle, pageMd,
    parseBlocks, fileToName, buildIndex, renderBlock, scenesFor, markerKeys, formatCitations,
    shortNote, sceneText, stripTicks,
  };
})(typeof window !== 'undefined' ? window : globalThis);
