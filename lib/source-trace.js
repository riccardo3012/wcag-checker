'use strict';

/*
 * Dal problema nel DOM al codice sorgente da correggere.
 *
 * Per ogni elemento segnalato cerca, in quest'ordine:
 *  1. attributi aggiunti dai plugin di build (code-inspector, vue-inspector, react-dev-inspector, Sentry);
 *  2. informazioni di sviluppo dei framework: React (_debugSource / _debugStack), Svelte (__svelte_meta),
 *     Vue (__file del componente), Angular (nome del componente);
 *  3. lo stack JavaScript che ha creato o inserito l'elemento, riportato al file originale con le source map
 *     (bundle → sourceMappingURL o intestazione SourceMap → posizione nel file sorgente);
 *  4. per l'HTML servito dal server: la riga nel documento HTML originale.
 * Nei siti in produzione senza source map pubblicate si ottiene di solito il punto 4 (o il bundle e la riga);
 * negli ambienti di sviluppo/test si arriva al file del componente e alla riga.
 */
const { SourceMapConsumer } = require('source-map-js');

const MAX_NODES = Number(process.env.SOURCE_TRACE_MAX_NODES || 300);
const MAX_MAPS = 25;
const MAX_MAP_BYTES = 25 * 1024 * 1024;
const BUDGET_MS = Number(process.env.SOURCE_TRACE_BUDGET_MS || 15000);

// --- Codice eseguito nella pagina prima dei suoi script: registra chi crea/inserisce gli elementi ---
function traceInit() {
  if (window.__a11yTrace) return;
  const created = new WeakMap(); // elemento → Error (stack formattato solo se serve)
  let count = 0;
  const LIMIT = 60000;
  const capture = () => {
    const prev = Error.stackTraceLimit;
    Error.stackTraceLimit = 40;
    const e = new Error('a11y-trace');
    Error.stackTraceLimit = prev;
    return e;
  };
  const mark = (el, e) => {
    if (count >= LIMIT || !el || el.nodeType !== 1 || created.has(el)) return;
    created.set(el, e);
    count++;
  };
  const markTree = (root, e, withRoot) => {
    if (!root || count >= LIMIT) return;
    if (withRoot && root.nodeType === 1) mark(root, e);
    if (root.querySelectorAll) { const all = root.querySelectorAll('*'); for (let i = 0; i < all.length && i < 3000; i++) mark(all[i], e); }
  };
  const wrap = (proto, name, after) => {
    const orig = proto && proto[name];
    if (typeof orig !== 'function') return;
    Object.defineProperty(proto, name, {
      configurable: true, writable: true,
      value: function (...args) { const r = orig.apply(this, args); try { after.call(this, args, r); } catch (e) { /* mai bloccare la pagina */ } return r; },
    });
  };
  // HTML inserito come stringa: gli elementi nuovi (e solo quelli) prendono lo stack di chi ha scritto l'HTML
  const markNew = (target, run) => {
    let before = null;
    try { const all = target && target.querySelectorAll ? target.querySelectorAll('*') : []; if (all.length < 5000) before = new Set(all); } catch (e) { /* ok */ }
    const r = run();
    try {
      if (target && target.querySelectorAll) {
        const e = capture();
        const all = target.querySelectorAll('*');
        for (let i = 0; i < all.length && i < 5000; i++) if (!before || !before.has(all[i])) mark(all[i], e);
      }
    } catch (e) { /* ok */ }
    return r;
  };
  // Creazione: il punto in cui il codice costruisce l'elemento
  wrap(Document.prototype, 'createElement', function (_a, el) { mark(el, capture()); });
  wrap(Document.prototype, 'createElementNS', function (_a, el) { mark(el, capture()); });
  // Copie di template (Vue, Lit e altri clonano HTML precompilato)
  wrap(Node.prototype, 'cloneNode', function (_a, copy) { markTree(copy, capture(), true); });
  wrap(Document.prototype, 'importNode', function (_a, copy) { markTree(copy, capture(), true); });
  const htmlSetter = (proto, prop) => {
    const d = proto && Object.getOwnPropertyDescriptor(proto, prop);
    if (!d || !d.set) return;
    Object.defineProperty(proto, prop, { ...d, set(v) { const t = prop === 'outerHTML' ? (this.parentNode || this) : this; markNew(t, () => d.set.call(this, v)); } });
  };
  htmlSetter(Element.prototype, 'innerHTML');
  htmlSetter(Element.prototype, 'outerHTML');
  const iah = Element.prototype.insertAdjacentHTML;
  Element.prototype.insertAdjacentHTML = function (...args) { return markNew(this.parentNode || this, () => iah.apply(this, args)); };
  window.__a11yTrace = {
    stackOf(el) {
      for (let c = el, depth = 0; c && depth < 4; c = c.parentElement, depth++) {
        const e = created.get(c);
        if (e) return { stack: String(e.stack || ''), self: depth === 0 };
      }
      return null;
    },
    isCreatedByScript(el) { return created.has(el); },
  };
}
const TRACE_INIT_SOURCE = `(${traceInit.toString()})();`;

// --- Raccolta delle informazioni nella pagina per ogni selettore ---------------------------
function collectInPage({ selectors }) {
  const ATTRS = [
    ['data-insp-path', (v) => { const p = v.split(':'); return { file: p[0], line: +p[1] || null, column: +p[2] || null }; }],
    ['data-v-inspector', (v) => { const m = /^(.*?):(\d+)(?::(\d+))?$/.exec(v); return m ? { file: m[1], line: +m[2], column: m[3] ? +m[3] : null } : { file: v }; }],
    ['data-inspector-relative-path', (v, el) => ({ file: v, line: +el.getAttribute('data-inspector-line') || null, column: +el.getAttribute('data-inspector-column') || null })],
    ['data-sentry-source-file', (v, el) => ({ file: v, component: el.getAttribute('data-sentry-component') || null })],
  ];
  const fnText = (fn) => { try { const t = Function.prototype.toString.call(fn); return t.length >= 30 && !/\[native code\]/.test(t) ? t.slice(0, 300) : null; } catch { return null; } };
  const nameOk = (n) => typeof n === 'string' && n.length > 2 && !/^(Anonymous|Fragment)$/.test(n);
  const fnName = (t) => (t && (typeof t === 'function' || typeof t === 'object') ? (t.displayName || t.name || (t.render && (t.render.displayName || t.render.name)) || null) : null);

  function react(el) {
    let key = null;
    for (const k in el) if (k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')) { key = k; break; }
    if (!key) return null;
    const fiber = el[key];
    const out = { framework: 'react', components: [] };
    const src = fiber && fiber._debugSource;
    if (src && src.fileName) Object.assign(out, { file: src.fileName, line: src.lineNumber || null, column: src.columnNumber || null });
    const ds = fiber && fiber._debugStack;
    if (!out.file && ds && ds.stack) out.stack = String(ds.stack);
    for (let o = fiber._debugOwner, i = 0; o && i < 6; o = o._debugOwner, i++) { const n = fnName(o.type || o); if (nameOk(n)) out.components.push(n); }
    if (!out.components.length) {
      for (let f = fiber.return, i = 0; f && i < 40 && out.components.length < 4; f = f.return, i++) { if (typeof f.type === 'function' || (f.type && f.type.render)) { const n = fnName(f.type); if (nameOk(n)) out.components.push(n); } }
    }
    // Funzione del componente che ha generato l'elemento: in produzione si ritrova nel bundle (vedi fnText)
    for (let f = fiber.return, i = 0; f && i < 40; f = f.return, i++) {
      const fn = typeof f.type === 'function' ? f.type : (f.type && typeof f.type.render === 'function' ? f.type.render : null);
      if (fn) { out.fnText = fnText(fn); break; }
    }
    return out;
  }
  function vue(el) {
    for (let c = el, d = 0; c && d < 15; c = c.parentElement, d++) {
      const inst = c.__vueParentComponent;
      if (inst) {
        const out = { framework: 'vue', components: [], componentFile: inst.type && inst.type.__file ? inst.type.__file : null };
        const fn = inst.type && (typeof inst.type.setup === 'function' ? inst.type.setup : typeof inst.type.render === 'function' ? inst.type.render : null);
        if (fn) out.fnText = fnText(fn);
        for (let i = inst, n = 0; i && n < 6; i = i.parent, n++) { const nm = i.type && (i.type.name || i.type.__name); if (nameOk(nm)) out.components.push(nm); }
        return out;
      }
      const vm = c.__vue__;
      if (vm) {
        const out = { framework: 'vue', components: [], componentFile: vm.$options && vm.$options.__file ? vm.$options.__file : null };
        for (let i = vm, n = 0; i && n < 6; i = i.$parent, n++) { const nm = i.$options && (i.$options.name || i.$options._componentTag); if (nameOk(nm)) out.components.push(nm); }
        return out;
      }
    }
    return null;
  }
  function svelte(el) {
    for (let c = el, d = 0; c && d < 3; c = c.parentElement, d++) {
      const m = c.__svelte_meta;
      if (m && m.loc && m.loc.file) {
        // Svelte 3/4: riga contata da 0; Svelte 5 (window.__svelte): da 1
        const v5 = !!window.__svelte;
        return { framework: 'svelte', file: m.loc.file, line: m.loc.line != null ? m.loc.line + (v5 ? 0 : 1) : null, column: m.loc.column != null ? m.loc.column + 1 : null, exact: d === 0, components: [] };
      }
    }
    return null;
  }
  function angular(el) {
    const ng = window.ng;
    if (!ng || typeof ng.getOwningComponent !== 'function') return null;
    try {
      const comps = [];
      for (let c = ng.getOwningComponent(el), i = 0; c && i < 5; i++) {
        const n = c.constructor && c.constructor.name;
        if (nameOk(n) && n !== 'Object') comps.push(n.replace(/^_/, ''));
        const host = ng.getHostElement ? ng.getHostElement(c) : null;
        c = host && host.parentElement ? ng.getOwningComponent(host.parentElement) : null;
      }
      return comps.length ? { framework: 'angular', components: comps } : null;
    } catch { return null; }
  }

  // Firma dell'elemento per ritrovarlo nell'HTML del server: tag + attributi stabili
  const SIG_ATTRS = ['id', 'name', 'src', 'href', 'type', 'for', 'action'];
  const sig = (el, withClass) => [el.localName, ...SIG_ATTRS.map((a) => el.getAttribute(a) || ''), withClass ? (el.getAttribute('class') || '').trim().replace(/\s+/g, ' ') : ''].join('\u0001');
  const tr = window.__a11yTrace;
  const byScript = (el) => (tr ? tr.isCreatedByScript(el) : false);
  let all = null;
  function sigIndex(el, withClass) {
    all = all || [...document.getElementsByTagName('*')];
    const s = sig(el, withClass);
    let k = 0;
    let total = 0;
    for (const x of all) {
      if (x.localName !== el.localName || byScript(x)) continue;
      if (sig(x, withClass) !== s) continue;
      if (x === el) k = total;
      total++;
    }
    return { sig: s, index: k, total };
  }

  return selectors.map((sel) => {
    let el = null;
    try { el = document.querySelector(sel); } catch { /* selettore non valido */ }
    if (!el) return null;
    const out = { tag: el.localName };
    for (let c = el, d = 0; c && d < 8 && !out.attr; c = c.parentElement, d++) {
      for (const [name, parse] of ATTRS) {
        const v = c.getAttribute(name);
        if (v) { out.attr = { ...parse(v, c), via: name, exact: d === 0 }; break; }
      }
    }
    out.fw = react(el) || svelte(el) || vue(el) || angular(el);
    const st = tr ? tr.stackOf(el) : null;
    if (st) out.created = st;
    out.byScript = byScript(el);
    if (!out.byScript) out.html = { strict: sigIndex(el, true), loose: sigIndex(el, false) };
    return out;
  });
}

// --- Lato server --------------------------------------------------------------------------
const LIB_URL = /\/node_modules\/|\/\.vite\/deps\/|\/@vite\/|\/@react-refresh|react-dom|\/react(\.production|\.development)?(\.min)?\.js|vue\.(runtime|global)|jquery|chunk-vendors|[/.~-]vendors?[.~-]|polyfills?[.-]|framework[.-][0-9a-f]|googletagmanager|gtag\/js|google-analytics|hotjar|recaptcha|zone\.js|webpack\/runtime|__playwright/i;
const LIB_SRC = /(^|\/)node_modules\/|^\(webpack\)|webpack\/(runtime|bootstrap)|^vite\/|@vite\/client|react-refresh|^\/?@id\//i;

// Percorso leggibile del file sorgente
function normalizePath(p) {
  let s = String(p || '').trim();
  if (!s) return '';
  s = s.replace(/^webpack:\/\/[^/]*\//, '').replace(/^webpack-internal:\/\/\/?/, '').replace(/^(vite|rollup|turbopack|file):\/\/\/?/, '');
  if (/^https?:\/\//i.test(s)) { try { s = new URL(s).pathname; } catch { /* ok */ } }
  s = s.replace(/[?#].*$/, '').replace(/\\/g, '/');
  // Percorso assoluto della macchina di sviluppo: dalla cartella src/ (o app/, pages/, components/)
  if (/^([a-z]:)?\//i.test(s)) {
    for (const dir of ['src', 'app', 'pages', 'components', 'lib', 'resources', 'frontend', 'client']) {
      const i = s.indexOf('/' + dir + '/');
      if (i >= 0) { s = s.slice(i + 1); break; }
    }
  }
  while (/^(\.\.?\/)/.test(s)) s = s.replace(/^\.\.?\//, '');
  return s.replace(/^\/+/, '');
}

// Frame "url:riga:colonna" di uno stack (formati Chromium, Firefox, WebKit)
function parseStack(stack) {
  const frames = [];
  for (const line of String(stack || '').split('\n')) {
    const m = /((?:https?|webpack-internal|webpack|file):\/\/[^\s()]+?):(\d+):(\d+)\)?\s*$/.exec(line.trim());
    if (m) frames.push({ url: m[1], line: Number(m[2]), column: Number(m[3]), fn: (/^\s*at\s+([^\s(]+)\s+\(/.exec(line) || /^([^@\s]+)@/.exec(line.trim()) || [])[1] || null });
  }
  return frames;
}

function snippetFrom(text, line, radius = 2) {
  if (!text || !line) return null;
  const lines = String(text).split(/\r?\n/);
  if (line > lines.length) return null;
  const start = Math.max(1, line - radius);
  const out = lines.slice(start - 1, Math.min(lines.length, line + radius)).map((l) => (l.length > 220 ? l.slice(0, 220) + '…' : l));
  return { start, line, lines: out };
}

// HTML del server: posizione dei tag di apertura, con le stesse firme calcolate nella pagina
const SIG_ATTRS = ['id', 'name', 'src', 'href', 'type', 'for', 'action'];
const decode = (v) => v.replace(/&(amp|quot|#39|apos|lt|gt|#x27|#34);/g, (_m, e) => ({ amp: '&', quot: '"', '#39': "'", apos: "'", lt: '<', gt: '>', '#x27': "'", '#34': '"' }[e]));
function indexHtml(html) {
  // Commenti e contenuto di script/style non contengono tag: vengono "spenti" mantenendo gli a capo
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  const clean = html.replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/(<(script|style|textarea|title)\b[^>]*>)([\s\S]*?)(<\/\2\s*>)/gi, (_m, a, _t, body, b) => a + blank(body) + b);
  const lineStarts = [0];
  for (let i = 0; i < clean.length; i++) if (clean.charCodeAt(i) === 10) lineStarts.push(i + 1);
  const lineAt = (pos) => { let lo = 0, hi = lineStarts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= pos) lo = mid; else hi = mid - 1; } return lo + 1; };
  const TAG = /<([a-zA-Z][\w:-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g;
  const ATTR = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  const strict = new Map();
  const loose = new Map();
  let m;
  while ((m = TAG.exec(clean))) {
    const tag = m[1].toLowerCase();
    const attrs = {};
    let a;
    ATTR.lastIndex = 0;
    while ((a = ATTR.exec(m[2] || ''))) { const k = a[1].toLowerCase(); if (!(k in attrs)) attrs[k] = decode(a[2] ?? a[3] ?? a[4] ?? ''); }
    const base = [tag, ...SIG_ATTRS.map((k) => attrs[k] || '')];
    const pos = { line: lineAt(m.index), column: m.index - lineStarts[lineAt(m.index) - 1] + 1 };
    const s1 = [...base, (attrs.class || '').trim().replace(/\s+/g, ' ')].join('\u0001');
    const s2 = [...base, ''].join('\u0001');
    (strict.get(s1) || strict.set(s1, []).get(s1)).push(pos);
    (loose.get(s2) || loose.set(s2, []).get(s2)).push(pos);
  }
  return { strict, loose, text: html };
}

/**
 * Aggiunge node.source ai nodi delle regole indicate.
 * ctx: { html (risposta del server), pageUrl, scripts: Map(url → Response di Playwright) }
 */
async function traceSources(page, rules, ctx = {}) {
  const started = Date.now();
  const nodes = [];
  for (const r of rules) for (const n of r.nodes) if (n.target && n.target.length === 1 && typeof n.target[0] === 'string') nodes.push(n);
  const list = nodes.slice(0, MAX_NODES);
  if (!list.length) return { traced: 0, total: nodes.length };
  const selectors = [...new Set(list.map((n) => n.target[0]))];
  const raw = await page.evaluate(collectInPage, { selectors }).catch(() => []);
  const info = new Map(selectors.map((s, i) => [s, raw[i]]));
  const htmlIdx = ctx.html ? indexHtml(ctx.html) : null;
  const maps = new Map(); // url bundle → { consumer, error }
  const scriptText = new Map();

  async function getText(url) {
    if (scriptText.has(url)) return scriptText.get(url);
    let txt = null;
    const resp = ctx.scripts && ctx.scripts.get(url);
    if (resp) txt = await resp.text().catch(() => null);
    if (txt == null) txt = await page.evaluate(async (u) => { try { const r = await fetch(u, { credentials: 'same-origin' }); return r.ok ? await r.text() : null; } catch { return null; } }, url).catch(() => null);
    scriptText.set(url, txt);
    return txt;
  }
  async function fetchMap(mapUrl) {
    if (mapUrl.startsWith('data:')) {
      const m = /^data:[^,]*?(;base64)?,(.*)$/s.exec(mapUrl);
      if (!m) return null;
      return m[1] ? Buffer.from(m[2], 'base64').toString('utf8') : decodeURIComponent(m[2]);
    }
    if (!/^https?:/i.test(mapUrl)) return null;
    // Scaricata dal browser della scansione: passa dal controllo di rete come ogni altra richiesta.
    return page.evaluate(async ({ u, max }) => {
      try {
        const r = await fetch(u, { credentials: 'same-origin' });
        if (!r.ok) return null;
        const t = await r.text();
        return t.length > max ? null : t;
      } catch { return null; }
    }, { u: mapUrl, max: MAX_MAP_BYTES }).catch(() => null);
  }
  async function consumerFor(url) {
    if (maps.has(url)) return maps.get(url);
    let entry = { consumer: null };
    maps.set(url, entry);
    if (maps.size > MAX_MAPS || Date.now() - started > BUDGET_MS) return entry;
    try {
      let mapUrl = null;
      const resp = ctx.scripts && ctx.scripts.get(url);
      if (resp) { const h = await resp.allHeaders().catch(() => ({})); mapUrl = h.sourcemap || h['x-sourcemap'] || null; }
      if (!mapUrl) {
        const txt = await getText(url);
        const m = txt && /\/\/[#@]\s*sourceMappingURL=([^\s'"]+)\s*$/m.exec(txt.slice(-300000));
        if (m) mapUrl = m[1];
      }
      if (!mapUrl) return entry;
      const abs = mapUrl.startsWith('data:') ? mapUrl : new URL(mapUrl, url).href;
      const json = await fetchMap(abs);
      if (!json) return entry;
      entry = { consumer: new SourceMapConsumer(JSON.parse(json.replace(/^\)\]\}'[^\n]*\n/, ''))), mapUrl: abs.startsWith('data:') ? 'inline' : abs };
      maps.set(url, entry);
    } catch { /* source map assente o non valida */ }
    return entry;
  }
  async function resolveFrame(f) {
    if (/^webpack-internal:/.test(f.url)) return { file: normalizePath(f.url), line: f.line, column: f.column, mapped: true };
    const { consumer } = await consumerFor(f.url);
    if (!consumer) return { file: normalizePath(f.url), line: f.line, column: f.column, mapped: false, url: f.url };
    let pos = consumer.originalPositionFor({ line: f.line, column: Math.max(0, f.column - 1) });
    if (!pos.source) pos = consumer.originalPositionFor({ line: f.line, column: Math.max(0, f.column - 1), bias: SourceMapConsumer.LEAST_UPPER_BOUND });
    if (!pos.source) return { file: normalizePath(f.url), line: f.line, column: f.column, mapped: false, url: f.url };
    let content = null;
    try { content = consumer.sourceContentFor(pos.source, true); } catch { /* ok */ }
    return { file: normalizePath(pos.source), rawSource: pos.source, line: pos.line, column: pos.column != null ? pos.column + 1 : null, mapped: true, content, fn: pos.name || null };
  }
  // Primo frame dello stack che appartiene al codice dell'applicazione (non a librerie o al framework)
  async function fromStack(stack) {
    let fallback = null;
    for (const f of parseStack(stack).slice(0, 25)) {
      if (LIB_URL.test(f.url)) continue;
      if (Date.now() - started > BUDGET_MS) break;
      const r = await resolveFrame(f);
      if (r.mapped && (LIB_SRC.test(r.rawSource || r.file) || /node_modules/.test(r.file))) continue;
      if (r.mapped) return r;
      if (!fallback) fallback = r;
    }
    return fallback;
  }

  // Componente in produzione: il testo della funzione si ritrova nel bundle, la source map dà file e riga
  const fnCache = new Map();
  async function fromFunctionText(text) {
    if (!text || !ctx.scripts) return null;
    if (fnCache.has(text)) return fnCache.get(text);
    let found = null;
    let hits = 0;
    for (const url of ctx.scripts.keys()) {
      if (Date.now() - started > BUDGET_MS) break;
      const body = await getText(url);
      if (!body) continue;
      const at = body.indexOf(text);
      if (at < 0) continue;
      hits += body.indexOf(text, at + 1) >= 0 ? 2 : 1;
      if (hits > 1) { found = null; break; }
      const before = body.slice(0, at);
      const line = before.split('\n').length;
      const column = at - before.lastIndexOf('\n');
      found = { url, line, column };
    }
    let r = null;
    if (found && !LIB_URL.test(found.url)) {
      const m = /^(?:async\s+)?function\s*\*?\s*([\w$]+)?/.exec(text);
      // la posizione del nome della funzione porta con sé il nome originale (names della source map)
      const nameCol = m && m[1] ? found.column + text.indexOf(m[1], m[0].length - m[1].length) : found.column;
      r = await resolveFrame({ url: found.url, line: found.line, column: nameCol });
      if (r && r.mapped && (LIB_SRC.test(r.rawSource || r.file) || /node_modules/.test(r.file))) r = null;
      if (r && !r.mapped) r = null;
    }
    fnCache.set(text, r);
    return r;
  }

  let traced = 0;
  for (const n of list) {
    const d = info.get(n.target[0]);
    if (!d) continue;
    let src = null;
    const comps = (d.fw && d.fw.components) || [];
    const fw = d.fw && d.fw.framework;
    const base = { component: comps[0] || null, components: comps.slice(0, 5), framework: fw || null };

    if (d.attr && d.attr.exact && d.attr.file) {
      src = { ...base, file: normalizePath(d.attr.file), line: d.attr.line || null, column: d.attr.column || null, via: 'data-attr', detail: d.attr.via, confidence: d.attr.line ? 'high' : 'medium', component: base.component || d.attr.component || null };
    }
    if (!src && d.fw && d.fw.file) {
      src = { ...base, file: normalizePath(d.fw.file), line: d.fw.line, column: d.fw.column, via: fw, confidence: d.fw.exact === false ? 'medium' : 'high' };
    }
    // Uno stack senza source map (bundle compilato) vale solo se non si trova di meglio
    let weak = null;
    if (!src && d.fw && d.fw.stack) {
      const r = await fromStack(d.fw.stack);
      const v = r && { ...base, file: r.file, line: r.line, column: r.column, via: fw, confidence: r.mapped ? 'high' : 'low', snippet: snippetFrom(r.content, r.line), url: r.mapped ? undefined : r.url };
      if (r && r.mapped) src = v; else if (v) weak = v;
    }
    if (!src && d.created) {
      const r = await fromStack(d.created.stack);
      const v = r && { ...base, file: r.file, line: r.line, column: r.column, via: 'stack', confidence: r.mapped ? (d.created.self ? 'high' : 'medium') : 'low',
        snippet: snippetFrom(r.content, r.line), url: r.mapped ? undefined : r.url, fn: r.fn || undefined };
      if (r && r.mapped) src = v; else if (v && !weak) weak = v;
    }
    if (!src && d.fw && d.fw.fnText) {
      const r = await fromFunctionText(d.fw.fnText);
      if (r) {
        src = { ...base, file: r.file, line: r.line, column: r.column, via: fw, confidence: 'medium', snippet: snippetFrom(r.content, r.line), component: base.component || r.fn || null };
        if (!src.components.length && r.fn) src.components = [r.fn];
        src.detail = 'component-definition';
      }
    }
    if (!src && d.attr && d.attr.file) {
      src = { ...base, file: normalizePath(d.attr.file), line: d.attr.line || null, column: d.attr.column || null, via: 'data-attr', detail: d.attr.via, confidence: 'medium', component: base.component || d.attr.component || null };
    }
    if (!src && d.fw && d.fw.componentFile) {
      src = { ...base, file: normalizePath(d.fw.componentFile), line: null, column: null, via: fw, confidence: 'medium' };
    }
    if (!src && d.html && htmlIdx) {
      for (const [kind, idx] of [['strict', htmlIdx.strict], ['loose', htmlIdx.loose]]) {
        const h = d.html[kind];
        const hits = idx.get(h.sig);
        if (!hits || !hits[h.index]) continue;
        const pos = hits[h.index];
        let file = '/';
        try { file = new URL(ctx.pageUrl).pathname || '/'; } catch { /* ok */ }
        src = { ...base, file, line: pos.line, column: pos.column, via: 'html', url: ctx.pageUrl,
          confidence: hits.length === h.total && kind === 'strict' ? 'high' : 'medium', snippet: snippetFrom(htmlIdx.text, pos.line) };
        break;
      }
    }
    if (!src && weak) src = weak;
    if (!src && comps.length) src = { ...base, file: null, line: null, column: null, via: fw, confidence: 'low' };
    if (src) {
      for (const k of Object.keys(src)) if (src[k] === undefined || src[k] === null || (Array.isArray(src[k]) && !src[k].length)) delete src[k];
      n.source = src;
      traced++;
    }
  }
  return { traced, total: nodes.length, maps: [...maps.values()].filter((m) => m.consumer).length };
}

module.exports = { TRACE_INIT_SOURCE, traceSources, normalizePath, parseStack, indexHtml };
