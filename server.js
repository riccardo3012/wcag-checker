'use strict';

const path = require('path');
const express = require('express');
const db = require('./lib/db');
const { scan, scanMatrix, VARIANTS } = require('./lib/scanner');
const { htmlToPdf } = require('./lib/pdf');
const { sanitizeReport, sanitizeChecklist, reportVersion, catalog } = require('./lib/report-schema');
const { closeBrowsers, engineAvailability, ENGINES, DEVICES, pageKey } = require('./lib/browser');
const { compareReports } = require('./lib/compare');
const testcases = require('./lib/testcases');
const flowsLib = require('./lib/flows');
const dashboard = require('./lib/dashboard');
const auth = require('./lib/auth');

const PORT = Number(process.env.PORT || 3000);
const MAX_CONCURRENT = Number(process.env.MAX_CONCURRENT_SCANS || 2);

const app = express();
app.disable('x-powered-by');
// Dietro un proxy HTTPS (es. hosting cloud): TRUST_PROXY=1 per riconoscere https e l'IP del client.
if (process.env.TRUST_PROXY) app.set('trust proxy', /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (!req.path.startsWith('/demo-site')) res.setHeader('X-Frame-Options', 'DENY');
  next();
});
app.use(express.json({ limit: '25mb' })); // i report salvati includono le schermate
app.use(express.static(path.join(__dirname, 'public')));
if (process.env.ENABLE_DEMO_SITE !== '0') app.use('/demo-site', express.static(path.join(__dirname, 'demo-site')));

// --- Accesso: tutte le API (tranne login e stato) richiedono un utente --------------------
// I lettori (viewer) possono consultare e fare scansioni, ma non salvare o modificare.
const VIEWER_WRITES = new Set(['/api/scan', '/api/matrix', '/api/pdf']);
app.use(['/api', '/evidence'], auth.attachUser(), (req, res, next) => {
  if (!auth.sameOrigin(req)) return res.status(403).json({ error: 'bad_origin' });
  const full = req.baseUrl + req.path;
  if (full.startsWith('/api/auth/') || full === '/api/health') return next();
  if (!req.user) return res.status(401).json({ error: 'unauthenticated' });
  if (full.startsWith('/api/users') && !auth.hasRole(req.user, 'admin')) return res.status(403).json({ error: 'forbidden' });
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (write && !VIEWER_WRITES.has(full) && !auth.hasRole(req.user, 'editor')) return res.status(403).json({ error: 'forbidden' });
  return next();
});

// --- Coda per limitare i browser aperti contemporaneamente -------------------------
let running = 0;
const waiting = [];
const acquire = () => (running < MAX_CONCURRENT ? (running++, Promise.resolve()) : new Promise((r) => waiting.push(r)));
const release = () => { const next = waiting.shift(); if (next) next(); else running--; };
async function limited(fn) { await acquire(); try { return await fn(); } finally { release(); } }

// --- Lavori lunghi (matrice, riproduzione flussi) -------------------------------------
const jobs = new Map();
function startJob(kind, fn, user) {
  const job = { id: db.newId('job'), kind, status: 'running', done: 0, total: 0, startedAt: Date.now() };
  Object.defineProperty(job, 'owner', { value: user ? user.id : null, enumerable: false });
  jobs.set(job.id, job);
  limited(() => fn((done, total) => { job.done = done; job.total = total; }))
    .then((result) => { job.status = 'done'; job.result = result; })
    .catch((err) => { job.status = 'error'; job.error = err.userFacing ? err.code : 'internal'; job.detail = err.detail; if (!err.userFacing) console.error(`[${kind}]`, err); })
    .finally(() => setTimeout(() => jobs.delete(job.id), 30 * 60 * 1000).unref());
  return job;
}
app.get('/api/jobs/:id', (req, res) => {
  const j = jobs.get(req.params.id);
  if (!j || (j.owner && j.owner !== req.user.id && !auth.hasRole(req.user, 'admin'))) return res.status(404).json({ error: 'not_found' });
  res.json(j);
});

const wrap = (fn) => async (req, res) => {
  try {
    const out = await fn(req, res);
    if (out !== undefined && !res.headersSent) res.json(out);
  } catch (err) {
    if (err.userFacing) return res.status(err.status || 422).json({ error: err.code, detail: err.detail });
    console.error('[api]', req.method, req.path, err);
    res.status(500).json({ error: 'internal' });
  }
};
const notFound = (res) => res.status(404).json({ error: 'not_found' });
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// --- Accesso e utenti ----------------------------------------------------------------------
const clientIp = (req) => req.ip || req.socket.remoteAddress || '';
app.get('/api/auth/me', wrap(async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'unauthenticated', setup: await auth.needsSetup() });
  const { sessionId, ...user } = req.user;
  return { user };
}));
app.post('/api/auth/login', wrap(async (req, res) => {
  const r = await auth.login(req.body?.username, req.body?.password, clientIp(req));
  auth.setSessionCookie(req, res, r.token, r.expires);
  return { user: r.user };
}));
app.post('/api/auth/logout', wrap(async (req, res) => {
  if (req.user) await auth.logout(req.user.sessionId);
  auth.clearSessionCookie(req, res);
  return { ok: true };
}));
app.post('/api/auth/setup', wrap(async (req, res) => {
  const b = req.body || {};
  const user = await auth.completeSetup({ code: b.code, username: b.username, name: b.name, password: b.password });
  const r = await auth.login(user.username, b.password, clientIp(req));
  auth.setSessionCookie(req, res, r.token, r.expires);
  console.log(`Configurazione completata: amministratore "${user.username}".`);
  return { user: r.user };
}));
app.post('/api/auth/password', wrap(async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'unauthenticated' });
  await auth.changeOwnPassword(req.user, req.body?.current, req.body?.password, req.user.sessionId);
  return { ok: true };
}));
app.patch('/api/auth/me', wrap(async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'unauthenticated' });
  if (typeof req.body?.name !== 'string') return res.status(400).json({ error: 'bad_request' });
  return auth.updateUser(req.user.id, { name: req.body.name });
}));

app.get('/api/users', wrap(async () => auth.listUsers()));
app.post('/api/users', wrap(async (req) => auth.createUser(req.body || {})));
app.patch('/api/users/:id', wrap(async (req, res) => (await auth.updateUser(req.params.id, req.body || {}, req.user)) || notFound(res)));
app.delete('/api/users/:id', wrap(async (req, res) => ((await auth.deleteUser(req.params.id, req.user)) ? { ok: true } : notFound(res))));

// --- Scansione singola ------------------------------------------------------------------
app.post('/api/scan', wrap(async (req, res) => {
  const url = str(req.body?.url, 2048);
  if (!url) return res.status(400).json({ error: 'empty_url' });
  const b = req.body;
  return limited(() => scan(url, {
    includeBestPractices: !!b.bestPractices, env: b.env || {}, sourceTrace: b.sourceTrace !== false,
    version: b.wcagVersion === '2.1' ? '2.1' : '2.2', levels: Array.isArray(b.levels) ? b.levels : undefined, documents: b.documents !== false, wcag22Checks: true,
  }));
}));

app.get('/api/engines', wrap(async () => ({ availability: await engineAvailability(), engines: ENGINES, devices: Object.keys(DEVICES), variants: Object.keys(VARIANTS) })));

// --- Matrice multi-ambiente ---------------------------------------------------------------
app.post('/api/matrix', wrap(async (req, res) => {
  const url = str(req.body?.url, 2048);
  if (!url) return res.status(400).json({ error: 'empty_url' });
  const combos = (Array.isArray(req.body.combos) ? req.body.combos : [])
    .filter((c) => ENGINES.includes(c.engine) && DEVICES[c.device] && VARIANTS[c.variant]);
  const job = startJob('matrix', (progress) => scanMatrix(url, combos, { onProgress: progress }), req.user);
  return { jobId: job.id };
}));

// --- Archivio scansioni ------------------------------------------------------------------
app.post('/api/scans', wrap(async (req, res) => {
  const r = sanitizeReport(req.body?.report); // ricostruito con tipi e formati rigidi
  const doc = {
    ...r,
    id: db.newId('scan'),
    name: str(req.body.name, 120) || r.title || r.finalUrl,
    project: str(req.body.project, 120),
    release: str(req.body.release, 120),
    notes: str(req.body.notes, 2000),
    pageKey: pageKey(r.finalUrl),
    savedAt: new Date().toISOString(),
    savedBy: req.user.name,
  };
  // Esiti della verifica guidata compilati prima di salvare: firmati da chi salva, con la data del server
  if (doc.checklist) {
    let seq = 0;
    for (const e of Object.values(doc.checklist)) { e.by = req.user.name; e.at = doc.savedAt; e.rev = ++seq; }
    doc.checklistSeq = seq;
  }
  await dashboard.scans.put(doc);
  return dashboard.scanSummary(doc);
}));
app.get('/api/scans', wrap(async (req) => (await dashboard.scans.list({ project: str(req.query.project, 120), parent: str(req.query.pageKey, 2048) }))
  .sort((a, b) => b.scannedAt.localeCompare(a.scannedAt))));
// Anche in lettura il report passa dalla validazione (protegge i dati salvati con versioni precedenti).
const cleanSaved = (s) => s && ({
  ...sanitizeReport(s), id: s.id, name: str(s.name, 120), project: str(s.project, 120), release: str(s.release, 120),
  notes: str(s.notes, 2000), pageKey: str(s.pageKey, 2048), savedAt: s.savedAt, savedBy: str(s.savedBy, 120), demo: !!s.demo,
});
app.get('/api/scans/:id', wrap(async (req, res) => cleanSaved(await dashboard.scans.get(req.params.id)) || notFound(res)));
app.patch('/api/scans/:id', wrap(async (req, res) => {
  const s = await dashboard.scans.get(req.params.id);
  if (!s) return notFound(res);
  for (const k of ['name', 'project', 'release', 'notes']) if (typeof req.body[k] === 'string') s[k] = str(req.body[k], k === 'notes' ? 2000 : 120);
  await dashboard.scans.put(s);
  return dashboard.scanSummary(s);
}));
// Verifica guidata: un criterio alla volta, autore e data assegnati dal server.
// Così due persone che lavorano sullo stesso report non si cancellano a vicenda gli esiti.
const scanLocks = new Map();
function withScanLock(id, fn) {
  const prev = scanLocks.get(id) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  scanLocks.set(id, tail);
  tail.then(() => { if (scanLocks.get(id) === tail) scanLocks.delete(id); });
  return run;
}
app.put('/api/scans/:id/checklist/:criterion', wrap(async (req, res) => {
  const c = String(req.params.criterion);
  if (!/^\d\.\d{1,2}\.\d{1,2}$/.test(c)) return res.status(400).json({ error: 'bad_criterion' });
  const b = req.body || {};
  const clear = b.s === null || b.s === '' || b.s === undefined;
  if (!clear && !['pass', 'fail', 'na'].includes(b.s)) return res.status(400).json({ error: 'bad_outcome' });
  return withScanLock(req.params.id, async () => {
    const s = await dashboard.scans.get(req.params.id);
    if (!s) return notFound(res);
    const version = reportVersion(s);
    if (!catalog(version).has(c)) return res.status(400).json({ error: 'bad_criterion' });
    const list = sanitizeChecklist(s.checklist, version);
    // Revisione dell'esito: chi modifica indica la revisione su cui ha lavorato (baseRev).
    // Se nel frattempo un collega ha salvato lo stesso criterio la modifica viene rifiutata (409).
    const curRev = list[c] ? list[c].rev || 0 : 0;
    if (b.baseRev !== undefined && b.baseRev !== null && Number(b.baseRev) !== curRev) {
      return res.status(409).json({ error: 'checklist_conflict', criterion: c, entry: list[c] || null, checklist: list });
    }
    const seq = Math.max(Number.isInteger(s.checklistSeq) ? s.checklistSeq : 0, ...Object.values(list).map((e) => e.rev || 0)) + 1;
    s.checklistSeq = seq;
    if (clear) delete list[c];
    else {
      const entry = { s: b.s, note: str(b.note, 2000), by: req.user.name, at: new Date().toISOString(), rev: seq };
      const tc = b.tc === undefined ? list[c] && list[c].tc : b.tc;
      if (typeof tc === 'string' && /^TC-\d{1,8}$/.test(tc)) entry.tc = tc;
      list[c] = entry;
    }
    s.checklist = list;
    await dashboard.scans.put(s);
    return { criterion: c, entry: list[c] || null, checklist: list };
  });
}));
app.delete('/api/scans/:id', wrap(async (req) => ({ ok: await dashboard.scans.remove(req.params.id) })));

// --- Confronto pre/post fix ----------------------------------------------------------------
app.get('/api/compare', wrap(async (req, res) => {
  const [a, b] = (await Promise.all([dashboard.scans.get(String(req.query.before || '')), dashboard.scans.get(String(req.query.after || ''))])).map(cleanSaved);
  if (!a || !b) return notFound(res);
  if (a.pageKey !== b.pageKey) return res.status(422).json({ error: 'different_pages' });
  const [before, after] = a.scannedAt <= b.scannedAt ? [a, b] : [b, a];
  const strip = (s) => ({ id: s.id, name: s.name, scannedAt: s.scannedAt, finalUrl: s.finalUrl, release: s.release, project: s.project, pageScreenshot: s.pageScreenshot,
    standard: s.standard, profile: s.profile, documents: s.documents });
  return { before: strip(before), after: strip(after), ...compareReports(before, after) };
}));

// --- Casi di test -------------------------------------------------------------------------------
app.get('/api/testcases', wrap(async (req) => testcases.list({ project: req.query.project, release: req.query.release, status: req.query.status })));
app.post('/api/testcases', wrap(async (req) => testcases.create(req.body || {}, req.user.name)));
app.post('/api/testcases/generate', wrap(async (req) => testcases.generate({
  criteria: req.body.criteria, url: str(req.body.url, 2048), project: str(req.body.project, 120), release: str(req.body.release, 120), lang: req.body.lang === 'en' ? 'en' : 'it', by: req.user.name,
})));
app.get('/api/testcases/:id', wrap(async (req, res) => (await testcases.get(req.params.id)) || notFound(res)));
app.put('/api/testcases/:id', wrap(async (req, res) => (await testcases.update(req.params.id, req.body || {}, req.user.name)) || notFound(res)));
app.delete('/api/testcases/:id', wrap(async (req) => ({ ok: await testcases.remove(req.params.id) })));

// Evidenze: caricamento binario (corpo della richiesta = file)
app.post('/api/evidence', express.raw({ type: Object.keys(db.EVIDENCE_TYPES), limit: '15mb' }), wrap(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'unsupported_type' });
  return db.saveEvidence(req.body, req.headers['content-type'].split(';')[0]);
}));
app.get('/evidence/:file', async (req, res) => {
  try {
    const ev = await db.getEvidence(req.params.file);
    if (!ev) return notFound(res);
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=86400, immutable');
    res.type(ev.mime).send(ev.data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'server_error' });
  }
});

// --- User flow: registrazione -------------------------------------------------------------------
// Ogni registrazione appartiene all'utente che l'ha aperta.
const recorderOwner = new Map();
const ownsRecorder = (req, res, next) => {
  const owner = recorderOwner.get(req.params.id);
  if (owner && owner !== req.user.id) return notFound(res);
  return next();
};
app.post('/api/recorder', wrap(async (req, res) => {
  const url = str(req.body?.url, 2048);
  if (!url) return res.status(400).json({ error: 'empty_url' });
  const s = await flowsLib.startSession({ url, env: req.body.env || {} });
  if (s && s.id) recorderOwner.set(s.id, req.user.id);
  return s;
}));
app.post('/api/recorder/:id/action', ownsRecorder, wrap(async (req) => flowsLib.sessionAction(req.params.id, req.body || {})));
app.get('/api/recorder/:id/checkpoint/:n', ownsRecorder, wrap(async (req, res) => flowsLib.sessionCheckpoint(req.params.id, Number(req.params.n)) || notFound(res)));
app.delete('/api/recorder/:id', ownsRecorder, wrap(async (req) => {
  recorderOwner.delete(req.params.id);
  return (await flowsLib.closeSession(req.params.id)) || { steps: [] };
}));

// --- User flow: salvataggio e riproduzione ---------------------------------------------------------
app.get('/api/flows', wrap(async () => (await flowsLib.flows.list()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))));
app.post('/api/flows', wrap(async (req) => flowsLib.saveFlow(req.body || {})));
app.get('/api/flows/:id', wrap(async (req, res) => (await flowsLib.flows.get(req.params.id)) || notFound(res)));
app.put('/api/flows/:id', wrap(async (req, res) => (await flowsLib.saveFlow(req.body || {}, req.params.id)) || notFound(res)));
app.delete('/api/flows/:id', wrap(async (req) => ({ ok: await flowsLib.flows.remove(req.params.id) })));
app.post('/api/flows/:id/run', wrap(async (req, res) => {
  if (!(await flowsLib.flows.get(req.params.id))) return notFound(res);
  const job = startJob('flow', (progress) => flowsLib.runFlow(req.params.id, { onProgress: progress }).then((r) => ({ runId: r.id })), req.user);
  return { jobId: job.id };
}));
app.get('/api/runs', wrap(async (req) => (await flowsLib.runs.list({ parent: str(req.query.flowId, 80) })).sort((a, b) => b.runAt.localeCompare(a.runAt))));
app.get('/api/runs/:id', wrap(async (req, res) => (await flowsLib.runs.get(req.params.id)) || notFound(res)));

// --- Dashboard ---------------------------------------------------------------------------------------
app.get('/api/projects', wrap(async () => dashboard.projects()));
app.get('/api/dashboard', wrap(async (req) => dashboard.compute({ project: str(req.query.project, 120), release: str(req.query.release, 120), version: str(req.query.version, 5) })));
app.post('/api/demo', wrap(async () => dashboard.seedDemo()));
app.delete('/api/demo', wrap(async () => { await dashboard.removeDemo(); return { ok: true }; }));

// PDF del report generato sul server (senza finestra di stampa)
app.post('/api/pdf', async (req, res) => {
  try {
    const b = req.body || {};
    const pdf = await htmlToPdf(b.html, { lang: b.lang, footer: str(b.footer, 200) });
    const name = (str(b.filename, 120) || 'report').replace(/[^\w.-]+/g, '-');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.pdf"`);
    res.send(pdf);
  } catch (err) {
    if (!err.userFacing) console.error('[pdf]', err);
    res.status(err.userFacing ? 422 : 500).json({ error: 'pdf_fail' });
  }
});

// Corpo della richiesta troppo grande o non valido: risposta JSON leggibile dall'interfaccia
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'too_large' });
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad_request' });
  return next(err);
});

app.get('/api/health', (_req, res) => res.json({ ok: true }));

let server = null;
db.init().then(async (where) => {
  const code = await auth.prepareSetup();
  server = app.listen(PORT, () => {
    console.log(`WCAG Checker in ascolto su http://localhost:${PORT} (database: ${where})`);
    if (code) {
      console.log('\n  Nessun utente configurato. Apri l\'app e crea l\'amministratore con questo codice:');
      console.log(`\n      CODICE DI CONFIGURAZIONE: ${code}\n`);
    }
  });
}).catch((err) => {
  console.error('Impossibile aprire il database:', err.message);
  process.exit(1);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    if (server) server.close();
    await db.close().catch(() => {});
    await flowsLib.closeAllSessions();
    await closeBrowsers();
    process.exit(0);
  });
}
