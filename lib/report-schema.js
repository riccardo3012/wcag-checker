'use strict';

/*
 * Validazione dei report che arrivano dall'esterno (POST /api/scans).
 * Il report viene ricostruito campo per campo con tipi e formati rigidi:
 * tutto ciò che non è previsto viene scartato, così nessun valore salvato
 * può introdurre HTML o URL inattesi nell'interfaccia di chi lo apre.
 */

const IMPACTS = ['critical', 'serious', 'moderate', 'minor'];
const KINDS = ['violation', 'incomplete'];
const ENV_ENUMS = {
  engine: ['chromium', 'firefox', 'webkit'],
  device: ['desktop', 'mobile', 'tablet'],
  orientation: ['portrait', 'landscape'],
  colorScheme: ['light', 'dark', 'no-preference'],
  forcedColors: ['active', 'none'],
  reducedMotion: ['reduce', 'no-preference'],
};
const MAX_RULES = 200;
const MAX_NODES = 20000; // oltre: il report viene rifiutato, mai tagliato in silenzio

const bad = (detail) => Object.assign(new Error('bad_report'), { userFacing: true, code: 'bad_report', detail });

const str = (v, max = 2000) => (typeof v === 'string' ? (v.length > max ? v.slice(0, max) + '…' : v) : '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pick = (v, list, def) => (list.includes(v) ? v : def);
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const b64 = (v, max) => (typeof v === 'string' && v.length <= max && v.length % 4 === 0 && B64.test(v) ? v : undefined);
const COLOR = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%deg]+\)|[a-z]{3,20})$/i;

function httpUrl(v, { required = false } = {}) {
  try {
    const u = new URL(String(v));
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
  } catch { /* non valido */ }
  if (required) throw bad('url');
  return '';
}
function isoDate(v) {
  const d = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(d) ? new Date().toISOString() : new Date(d).toISOString();
}
function textPair(v) {
  const o = v && typeof v === 'object' ? v : {};
  return { title: str(o.title, 500), description: str(o.description, 2000) };
}
function strMap(v, maxKeys = 40, maxLen = 400) {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [k, val] of Object.entries(v).slice(0, maxKeys)) {
    if (/^[a-z][a-z0-9:_-]{0,60}$/i.test(k) && (typeof val === 'string' || typeof val === 'number')) out[k] = str(String(val), maxLen);
  }
  return out;
}
function target(v) {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 10).map((t) => (Array.isArray(t) ? t.slice(0, 10).map((x) => str(x, 500)) : str(t, 500)));
}

function node(n, ruleImpact) {
  if (!n || typeof n !== 'object') throw bad('node');
  const out = {
    selector: str(n.selector, 1000),
    target: target(n.target),
    html: str(n.html, 1300),
    summary: { en: str(n.summary && n.summary.en, 3000), it: str(n.summary && n.summary.it, 3000) },
    impact: pick(n.impact, IMPACTS, ruleImpact),
  };
  const shot = b64(n.screenshot, 2_000_000);
  if (shot) out.screenshot = shot;
  if (n.contrast && typeof n.contrast === 'object') {
    const c = n.contrast;
    if (COLOR.test(String(c.fg)) && COLOR.test(String(c.bg))) {
      out.contrast = { fg: String(c.fg), bg: String(c.bg), ratio: num(c.ratio), expected: str(String(c.expected ?? ''), 20), fontSize: str(String(c.fontSize ?? ''), 30), fontWeight: str(String(c.fontWeight ?? ''), 30) };
    }
  }
  if (n.inspect && typeof n.inspect === 'object') {
    const i = n.inspect;
    out.inspect = { xpath: str(i.xpath, 1000), css: str(i.css, 1000), attrs: strMap(i.attrs), accName: typeof i.accName === 'string' ? str(i.accName, 500) : null, role: typeof i.role === 'string' ? str(i.role, 60) : null };
  }
  if (n.detail && typeof n.detail === 'object') {
    out.detail = strMap(n.detail, 10, 300);
    // indirizzo del documento collegato: completo (serve al confronto), solo il testo mostrato si abbrevia
    const u = typeof n.detail.url === 'string' && n.detail.url.length <= 8192 ? httpUrl(n.detail.url) : '';
    if (u) out.detail.url = u; else delete out.detail.url;
  }
  const src = source(n.source);
  if (src) out.source = src;
  return out;
}

// Posizione nel codice sorgente (lib/source-trace.js)
const VIAS = ['data-attr', 'react', 'vue', 'svelte', 'angular', 'stack', 'html'];
const posInt = (v) => (Number.isInteger(v) && v > 0 && v < 1e7 ? v : undefined);
function source(s) {
  if (!s || typeof s !== 'object' || !VIAS.includes(s.via)) return null;
  const out = { via: s.via, confidence: pick(s.confidence, ['high', 'medium', 'low'], 'low') };
  const file = str(s.file, 500);
  if (file) out.file = file;
  if (posInt(s.line)) out.line = s.line;
  if (posInt(s.column)) out.column = s.column;
  for (const k of ['component', 'framework', 'detail', 'fn']) { const v = str(s[k], 120); if (v) out[k] = v; }
  if (Array.isArray(s.components)) out.components = s.components.filter((c) => typeof c === 'string').slice(0, 5).map((c) => str(c, 120));
  const url = httpUrl(s.url);
  if (url) out.url = url;
  if (s.snippet && typeof s.snippet === 'object' && Array.isArray(s.snippet.lines) && posInt(s.snippet.start)) {
    out.snippet = { start: s.snippet.start, line: posInt(s.snippet.line) || s.snippet.start, lines: s.snippet.lines.slice(0, 7).map((l) => str(l, 230)) };
  }
  return out.file || out.component ? out : null;
}

function rule(r) {
  if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !/^[a-z0-9-]{1,80}$/i.test(r.id)) throw bad('rule_id');
  const impact = pick(r.impact, IMPACTS, 'minor');
  const text = r.text && typeof r.text === 'object' ? r.text : {};
  if (Array.isArray(r.nodes) && r.nodes.length > MAX_NODES) throw bad('too_many_nodes');
  const nodes = Array.isArray(r.nodes) ? r.nodes.map((n) => node(n, impact)).filter(Boolean) : [];
  const out = {
    id: r.id,
    kind: pick(r.kind, KINDS, 'violation'),
    impact,
    criteria: Array.isArray(r.criteria) ? r.criteria.filter((c) => typeof c === 'string' && /^\d\.\d{1,2}\.\d{1,2}$/.test(c)).slice(0, 10) : [],
    helpUrl: httpUrl(r.helpUrl),
    text: { en: textPair(text.en), it: textPair(text.it || text.en) },
    nodes,
  };
  if (r.custom === true) out.custom = true;
  return out;
}

function env(e) {
  if (!e || typeof e !== 'object') return null;
  const out = {};
  for (const [k, list] of Object.entries(ENV_ENUMS)) if (list.includes(e[k])) out[k] = e[k];
  if ([1, 2, 4].includes(e.zoom)) out.zoom = e.zoom;
  return out;
}

// Esiti della verifica guidata: { "2.4.11": { s: 'pass'|'fail'|'na', note, by, at, tc } }
// Si conservano tutti i criteri validi del catalogo della versione (A, AA e AAA), nessun limite fisso.
require('../public/wcag-data.js');
const { criteriaFor, versionOf } = globalThis.WCAG_DATA;
const catalog = (version) => new Set(criteriaFor(version === '2.1' ? '2.1' : '2.2', ['A', 'AA', 'AAA']));
function checklist(v, version = '2.2') {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  const valid = catalog(version);
  for (const [k, r] of Object.entries(v).slice(0, 500)) {
    if (!valid.has(k) || !r || typeof r !== 'object' || !['pass', 'fail', 'na'].includes(r.s)) continue;
    const e = { s: r.s, note: str(r.note, 2000), by: str(r.by, 120), at: isoDate(r.at) };
    if (typeof r.tc === 'string' && /^TC-\d{1,8}$/.test(r.tc)) e.tc = r.tc;
    if (Number.isInteger(r.rev) && r.rev > 0) e.rev = r.rev;
    out[k] = e;
  }
  return out;
}
// Versione WCAG di un report (profilo, altrimenti dall'etichetta dello standard)
const reportVersion = (r) => (r && r.profile && r.profile.version === '2.1' ? '2.1' : r && r.profile ? '2.2' : versionOf(r && r.standard));

// Documenti collegati (lib/documents.js)
function documentEntry(d) {
  if (!d || typeof d !== 'object') return null;
  const url = typeof d.url === 'string' && d.url.length <= 8192 ? httpUrl(d.url) : '';
  if (!url) return null;
  const out = { url, type: pick(d.type, ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'epub'], 'pdf'),
    status: pick(d.status, ['ok', 'error', 'skipped', 'manual'], 'manual'), links: num(d.links) || 0 };
  for (const k of ['pages', 'size', 'pagesChecked', 'textPages', 'unreadablePages']) if (num(d[k]) != null) out[k] = num(d[k]);
  if (Array.isArray(d.pagesNoText)) out.pagesNoText = d.pagesNoText.filter((x) => Number.isInteger(x) && x > 0).slice(0, 200);
  for (const k of ['tagged', 'encrypted', 'displayTitle', 'accessAllowed', 'hasText', 'imageOnly', 'partlyImage', 'textComplete']) if (typeof d[k] === 'boolean') out[k] = d[k];
  for (const [k, max] of [['lang', 20], ['title', 200]]) if (typeof d[k] === 'string') out[k] = str(d[k], max); else if (d[k] === null) out[k] = null;
  if (Array.isArray(d.unchecked)) out.unchecked = [...new Set(d.unchecked.filter((x) => ['lang', 'title', 'text', 'tagged', 'access'].includes(x)))];
  if (Number.isInteger(d.httpStatus) && d.httpStatus >= 100 && d.httpStatus < 600) out.httpStatus = d.httpStatus;
  if (d.error) out.error = pick(d.error, ['too_big', 'private_host', 'download'], 'download');
  return out;
}

// Profilo effettivo della scansione (versione, livelli, regole eseguite)
function profile(p) {
  if (!p || typeof p !== 'object') return null;
  const levels = Array.isArray(p.levels) ? ['A', 'AA', 'AAA'].filter((l) => p.levels.includes(l)) : [];
  const out = { version: p.version === '2.1' ? '2.1' : '2.2', levels: levels.length ? levels : ['A', 'AA'] };
  for (const k of ['bestPractices', 'dynamic', 'wcag22Checks', 'documents']) out[k] = p[k] === true;
  out.rules = Array.isArray(p.rules) ? [...new Set(p.rules.filter((id) => typeof id === 'string' && /^[a-z0-9-]{1,80}$/i.test(id)))].slice(0, 600) : null;
  return out;
}

function sanitizeReport(r) {
  if (!r || typeof r !== 'object') throw bad('report');
  if (!Array.isArray(r.violations)) throw bad('violations');
  if (r.violations.length > MAX_RULES || (Array.isArray(r.incomplete) && r.incomplete.length > MAX_RULES)) throw bad('too_many_rules');
  const out = {
    finalUrl: httpUrl(r.finalUrl, { required: true }),
    requestedUrl: httpUrl(r.requestedUrl) || undefined,
    title: str(r.title, 300),
    engine: str(r.engine, 60) || 'axe-core',
    standard: str(r.standard, 60) || 'WCAG 2.1 A/AA',
    violations: r.violations.map(rule).filter(Boolean),
    incomplete: Array.isArray(r.incomplete) ? r.incomplete.map(rule).filter(Boolean) : [],
    scannedAt: isoDate(r.scannedAt),
    durationMs: num(r.durationMs) || 0,
    httpStatus: Number.isInteger(r.httpStatus) ? r.httpStatus : null,
    env: env(r.env),
  };
  const shot = b64(r.pageScreenshot, 8_000_000);
  if (shot) out.pageScreenshot = shot;
  if (Array.isArray(r.levels)) { const lv = ['A', 'AA', 'AAA'].filter((l) => r.levels.includes(l)); if (lv.length) out.levels = lv; }
  const pr = profile(r.profile);
  if (pr) out.profile = pr;
  const cl = checklist(r.checklist, out.profile ? out.profile.version : versionOf(out.standard));
  if (Object.keys(cl).length) out.checklist = cl;
  if (Array.isArray(r.documents)) out.documents = r.documents.slice(0, 100).map(documentEntry).filter(Boolean);
  if (r.sourceTrace && typeof r.sourceTrace === 'object') {
    out.sourceTrace = { traced: num(r.sourceTrace.traced) || 0, total: num(r.sourceTrace.total) || 0, maps: num(r.sourceTrace.maps) || 0 };
  }
  return out;
}

module.exports = { sanitizeReport, sanitizeChecklist: checklist, reportVersion, catalog, IMPACTS };
