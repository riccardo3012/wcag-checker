'use strict';

// Gestione casi di test: modelli per criterio WCAG, ID univoci, esecuzioni.
require('../public/wcag-data.js');
const { CRITERIA, stepsFor, criteriaFor } = globalThis.WCAG_DATA;
const db = require('./db');

const STATUSES = ['not_run', 'pass', 'fail', 'blocked', 'na'];
const SEVERITIES = ['critical', 'serious', 'moderate', 'minor'];
const tcTable = db.collection('testcases', { columns: (t) => ({ status: t.status, ts: t.createdAt }) });

// Numerazione progressiva atomica nel database: riserva n ID consecutivi.
async function reserveIds(n) {
  const first = await db.nextSeq('testcase', n);
  return Array.from({ length: n }, (_, i) => 'TC-' + String(first + i).padStart(4, '0'));
}

function fromTemplate(criterion, { url = '', project = '', release = '', lang = 'it' } = {}) {
  const c = CRITERIA[criterion];
  const t = c[lang === 'en' ? 'en' : 'it'];
  const specific = stepsFor(criterion, lang);
  const steps = [
    (lang === 'en' ? 'Open ' : 'Apri ') + (url || (lang === 'en' ? 'the page under test' : 'la pagina da testare')),
    ...specific,
  ];
  return {
    criterion,
    title: `${criterion} ${t.name}`,
    level: c.level,
    severity: c.level === 'A' ? 'serious' : 'moderate',
    preconditions: lang === 'en'
      ? `Page reachable${url ? ' at ' + url : ''}. Browser and assistive technology from the environment field available.`
      : `Pagina raggiungibile${url ? ' all\'indirizzo ' + url : ''}. Browser e tecnologia assistiva indicati nell'ambiente disponibili.`,
    steps,
    expected: t.check,
    url, project, release,
  };
}

function normalize(input, existing = {}, evidenceOk = new Set()) {
  const out = { ...existing };
  const str = (v, max = 4000) => (typeof v === 'string' ? v.slice(0, max) : undefined);
  for (const k of ['title', 'preconditions', 'expected', 'actual', 'environment', 'tester', 'url', 'project', 'release', 'notes', 'defect']) {
    const v = str(input[k]);
    if (v !== undefined) out[k] = v;
  }
  if (typeof input.criterion === 'string' && CRITERIA[input.criterion]) out.criterion = input.criterion;
  if (Array.isArray(input.steps)) out.steps = input.steps.map((s) => String(s).slice(0, 1000)).filter(Boolean).slice(0, 50);
  if (STATUSES.includes(input.status)) out.status = input.status;
  if (SEVERITIES.includes(input.severity)) out.severity = input.severity;
  if (typeof input.executedAt === 'string' && !Number.isNaN(Date.parse(input.executedAt))) out.executedAt = new Date(input.executedAt).toISOString();
  if (Array.isArray(input.evidence)) {
    out.evidence = input.evidence.filter((e) => e && (typeof e.text === 'string' || evidenceOk.has(e.file)))
      .map((e) => ({ file: e.file && evidenceOk.has(e.file) ? e.file : undefined, mime: e.mime, name: str(e.name, 200), text: str(e.text, 2000) }))
      .slice(0, 30);
  }
  if (typeof input.scanId === 'string' && db.isSafeId(input.scanId)) out.scanId = input.scanId;
  return out;
}

const evidenceOf = (input) => db.existingEvidence(Array.isArray(input.evidence) ? input.evidence.map((e) => e && e.file) : []);

const api = {
  list: (filter = {}) => tcTable.list({ project: filter.project, release: filter.release, status: filter.status }),
  get: (id) => tcTable.get(id),
  async create(input, by = '') {
    const now = new Date().toISOString();
    const row = normalize(input, { status: 'not_run', steps: [], evidence: [], history: [], createdAt: now, updatedAt: now, severity: 'moderate' }, await evidenceOf(input));
    if (by) row.createdBy = row.updatedBy = String(by).slice(0, 120);
    if (!row.criterion) throw Object.assign(new Error('bad_criterion'), { userFacing: true, code: 'bad_criterion' });
    [row.id] = await reserveIds(1);
    await tcTable.put(row);
    return row;
  },
  async generate({ criteria, url, project, release, lang, by = '' }) {
    const existing = await tcTable.list({ project, release });
    // Campo omesso = tutti i criteri; lista (anche vuota) = solo quelli indicati.
    const list = (Array.isArray(criteria) ? criteria : criteriaFor()).filter((c) => CRITERIA[c]);
    const now = new Date().toISOString();
    // Non duplicare: stesso criterio, stessa pagina, stesso progetto/release
    const todo = [...new Set(list)].filter((c) => !existing.some((r) => r.criterion === c && (r.url || '') === (url || '') && (r.project || '') === (project || '') && (r.release || '') === (release || '')));
    if (!todo.length) return [];
    const ids = await reserveIds(todo.length);
    const created = todo.map((c, i) => ({ id: ids[i], status: 'not_run', evidence: [], history: [], createdAt: now, updatedAt: now, ...fromTemplate(c, { url, project, release, lang }), ...(by ? { createdBy: String(by).slice(0, 120) } : {}) }));
    await tcTable.putMany(created);
    return created;
  },
  async update(id, input, by = '') {
    const prev = await tcTable.get(id);
    if (!prev) return null;
    const next = normalize(input, prev, await evidenceOf(input));
    next.updatedAt = new Date().toISOString();
    if (by) next.updatedBy = String(by).slice(0, 120);
    // Storico delle esecuzioni: registra quando cambia esito o data di esecuzione
    const execChanged = typeof input.executedAt === 'string' && next.executedAt !== prev.executedAt;
    if (STATUSES.includes(input.status) && input.status !== 'not_run' && (input.status !== prev.status || execChanged)) {
      next.executedAt = next.executedAt || new Date().toISOString();
      next.history = [...(prev.history || []), { status: next.status, actual: next.actual || '', tester: next.tester || '', environment: next.environment || '', executedAt: next.executedAt, ...(by ? { by: String(by).slice(0, 120) } : {}) }].slice(-50);
    }
    await tcTable.put(next);
    return next;
  },
  remove: (id) => tcTable.remove(id),
  removeDemo: () => tcTable.removeWhere({ demo: true }),
  async bulkInsert(list) { // usato dai dati dimostrativi
    const ids = await reserveIds(list.length);
    list.forEach((r, i) => { r.id = ids[i]; });
    await tcTable.putMany(list);
  },
};

module.exports = { ...api, STATUSES, SEVERITIES, fromTemplate };
