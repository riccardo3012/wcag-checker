'use strict';

/*
 * Archivio dati su database.
 * - Predefinito: SQLite (file DATA_DIR/wcag-checker.db), nessun server da installare.
 * - PostgreSQL: impostare DATABASE_URL=postgres://utente:password@host:5432/nome
 * Le tabelle si creano da sole all'avvio. I dati del vecchio formato a file JSON
 * (versioni fino alla 0.3) vengono importati automaticamente la prima volta.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const DATABASE_URL = process.env.DATABASE_URL || '';
const KIND = /^postgres(ql)?:\/\//i.test(DATABASE_URL) ? 'postgres' : 'sqlite';
const SQLITE_FILE = path.resolve(process.env.SQLITE_FILE || path.join(DATA_DIR, 'wcag-checker.db'));

const newId = (prefix) => `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
const isSafeId = (id) => typeof id === 'string' && /^[a-z]+_[a-z0-9]+$/i.test(id);
const userError = (code) => Object.assign(new Error(code), { userFacing: true, code });

// --- Driver ------------------------------------------------------------------------
// Interfaccia comune: query(sql, params) → righe; tx(fn) esegue fn(query) in una transazione.
// Le query usano "?" come segnaposto; per PostgreSQL diventano $1, $2…
let driver = null;

function sqliteDriver() {
  const Database = require('better-sqlite3');
  fs.mkdirSync(path.dirname(SQLITE_FILE), { recursive: true });
  const conn = new Database(SQLITE_FILE);
  conn.pragma('journal_mode = WAL');
  conn.pragma('busy_timeout = 5000');
  conn.pragma('foreign_keys = ON');
  const cache = new Map();
  const prep = (sql) => { let s = cache.get(sql); if (!s) { s = conn.prepare(sql); cache.set(sql, s); } return s; };
  const run = (sql, params = []) => {
    const st = prep(sql);
    return st.reader ? st.all(params) : (st.run(params), []);
  };
  return {
    kind: 'sqlite',
    async exec(sql) { conn.exec(sql); },
    async query(sql, params) { return run(sql, params); },
    // better-sqlite3 è sincrono: la transazione esegue tutto senza cedere il controllo.
    async tx(fn) {
      const ops = [];
      await fn(async (sql, params) => { ops.push([sql, params]); return []; });
      conn.transaction(() => { for (const [sql, params] of ops) run(sql, params); })();
    },
    async close() { conn.close(); },
    describe: () => `SQLite ${SQLITE_FILE}`,
  };
}

function pgDriver() {
  const { Pool, types } = require('pg');
  types.setTypeParser(20, (v) => Number(v)); // bigint → number (contatori)
  const ssl = /sslmode=(require|verify)/i.test(DATABASE_URL) || process.env.PGSSL === '1' ? { rejectUnauthorized: process.env.PGSSL_INSECURE !== '1' } : undefined;
  const pool = new Pool({ connectionString: DATABASE_URL, ssl, max: Number(process.env.PG_POOL_SIZE) || 10 });
  const toPg = (sql) => { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); };
  const q = (client) => async (sql, params = []) => (await client.query(toPg(sql), params)).rows;
  return {
    kind: 'postgres',
    async exec(sql) { await pool.query(sql); },
    query: q(pool),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await fn(q(client));
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally { client.release(); }
    },
    async close() { await pool.end(); },
    describe: () => { try { const u = new URL(DATABASE_URL); return `PostgreSQL ${u.hostname}:${u.port || 5432}${u.pathname}`; } catch { return 'PostgreSQL'; } },
  };
}

const q = (sql, params) => driver.query(sql, params);

// --- Schema ------------------------------------------------------------------------
const COLLECTIONS = ['scans', 'testcases', 'flows', 'runs'];

function schema(kind) {
  const json = kind === 'postgres' ? 'JSONB' : 'TEXT';
  const blob = kind === 'postgres' ? 'BYTEA' : 'BLOB';
  const big = kind === 'postgres' ? 'BIGINT' : 'INTEGER';
  const out = [];
  for (const t of COLLECTIONS) {
    out.push(`CREATE TABLE IF NOT EXISTS ${t} (
      id TEXT PRIMARY KEY,
      project TEXT NOT NULL DEFAULT '',
      rel TEXT NOT NULL DEFAULT '',
      status TEXT,
      parent_id TEXT,
      demo INTEGER NOT NULL DEFAULT 0,
      ts TEXT NOT NULL,
      summary ${json},
      doc ${json} NOT NULL)`);
    out.push(`CREATE INDEX IF NOT EXISTS ${t}_scope ON ${t} (project, rel)`);
    out.push(`CREATE INDEX IF NOT EXISTS ${t}_parent ON ${t} (parent_id)`);
  }
  out.push(`CREATE TABLE IF NOT EXISTS evidence (
    id TEXT PRIMARY KEY, file TEXT NOT NULL UNIQUE, mime TEXT NOT NULL, size ${big} NOT NULL,
    created_at TEXT NOT NULL, data ${blob} NOT NULL)`);
  out.push(`CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value ${big} NOT NULL)`);
  out.push(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  // Utenti e sessioni di accesso (vedi lib/auth.js)
  out.push(`CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '', role TEXT NOT NULL,
    password TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_login TEXT)`);
  out.push(`CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL, expires_at TEXT NOT NULL, last_seen TEXT NOT NULL)`);
  out.push(`CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)`);
  return out;
}

const parse = (v) => (v == null ? null : typeof v === 'string' ? JSON.parse(v) : v);

// --- Collezioni ---------------------------------------------------------------------
// Ogni documento è salvato intero (doc) più un riepilogo (summary) per gli elenchi,
// con le colonne usate per filtrare: progetto, release, stato, collegamento, data.
function collection(table, { summarize = null, columns = () => ({}) } = {}) {
  if (!COLLECTIONS.includes(table)) throw new Error('unknown collection ' + table);
  const listCol = summarize ? 'summary' : 'doc';
  const row = (doc) => {
    const c = columns(doc);
    return [doc.id, doc.project || '', doc.release || '', c.status ?? null, c.parent ?? null, doc.demo ? 1 : 0,
      c.ts || doc.updatedAt || doc.createdAt || new Date().toISOString(),
      summarize ? JSON.stringify(summarize(doc)) : null, JSON.stringify(doc)];
  };
  const UPSERT = `INSERT INTO ${table} (id, project, rel, status, parent_id, demo, ts, summary, doc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET project = excluded.project, rel = excluded.rel, status = excluded.status, parent_id = excluded.parent_id,
    demo = excluded.demo, ts = excluded.ts, summary = excluded.summary, doc = excluded.doc`;

  const api = {
    // filter: { project, release, status, parent, demo }
    async list(filter = {}) {
      const where = [];
      const params = [];
      const add = (col, v) => { where.push(`${col} = ?`); params.push(v); };
      if (filter.project) add('project', filter.project);
      if (filter.release) add('rel', filter.release);
      if (filter.status) add('status', filter.status);
      if (filter.parent) add('parent_id', filter.parent);
      if (filter.demo !== undefined) add('demo', filter.demo ? 1 : 0);
      const rows = await q(`SELECT ${listCol} AS v FROM ${table}${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY ts, id`, params);
      return rows.map((r) => parse(r.v));
    },
    async get(id) {
      if (typeof id !== 'string' || !id || id.length > 80) return null;
      const rows = await q(`SELECT doc FROM ${table} WHERE id = ?`, [id]);
      return rows.length ? parse(rows[0].doc) : null;
    },
    async put(doc) { await q(UPSERT, row(doc)); return doc; },
    async putMany(docs) {
      if (!docs.length) return docs;
      await driver.tx(async (tq) => { for (const d of docs) await tq(UPSERT, row(d)); });
      return docs;
    },
    async remove(id) {
      if (typeof id !== 'string' || !id) return false;
      const before = await q(`SELECT id FROM ${table} WHERE id = ?`, [id]);
      if (!before.length) return false;
      await q(`DELETE FROM ${table} WHERE id = ?`, [id]);
      return true;
    },
    async removeWhere(filter) {
      const where = [];
      const params = [];
      if (filter.demo !== undefined) { where.push('demo = ?'); params.push(filter.demo ? 1 : 0); }
      if (filter.parent) { where.push('parent_id = ?'); params.push(filter.parent); }
      if (!where.length) throw new Error('removeWhere needs a filter');
      await q(`DELETE FROM ${table} WHERE ${where.join(' AND ')}`, params);
    },
    async count() { const r = await q(`SELECT COUNT(*) AS n FROM ${table}`); return Number(r[0].n); },
  };
  registry[table] = api;
  return api;
}
const registry = {};

// Contatore atomico (es. numerazione TC-0001). Riserva n numeri e restituisce il primo.
async function nextSeq(name, n = 1) {
  const r = await q(`INSERT INTO counters (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = counters.value + excluded.value RETURNING value`, [name, n]);
  return Number(r[0].value) - n + 1;
}
async function ensureSeqAtLeast(name, min) {
  await q(`INSERT INTO counters (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = CASE WHEN counters.value < excluded.value THEN excluded.value ELSE counters.value END`, [name, min]);
}

async function getMeta(key) { const r = await q('SELECT value FROM meta WHERE key = ?', [key]); return r.length ? r[0].value : null; }
async function setMeta(key, value) {
  await q('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [key, String(value)]);
}

// --- Evidenze (salvate nel database) ------------------------------------------------
const EVIDENCE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf', 'text/plain': 'txt', 'video/webm': 'webm', 'video/mp4': 'mp4' };
const EV_FILE = /^ev_[a-z0-9]+\.[a-z0-9]+$/i;

async function saveEvidence(buffer, mime) {
  const ext = EVIDENCE_TYPES[mime];
  if (!ext) throw userError('unsupported_type');
  const id = newId('ev');
  const file = `${id}.${ext}`;
  await q('INSERT INTO evidence (id, file, mime, size, created_at, data) VALUES (?, ?, ?, ?, ?, ?)', [id, file, mime, buffer.length, new Date().toISOString(), buffer]);
  return { id, file, mime, size: buffer.length };
}
async function getEvidence(file) {
  if (typeof file !== 'string' || !EV_FILE.test(file)) return null;
  const r = await q('SELECT mime, data FROM evidence WHERE file = ?', [file]);
  return r.length ? { mime: r[0].mime, data: Buffer.from(r[0].data) } : null;
}
// Restituisce l'insieme dei file di evidenza esistenti tra quelli indicati.
async function existingEvidence(files) {
  const list = [...new Set(files.filter((f) => typeof f === 'string' && EV_FILE.test(f)))].slice(0, 100);
  if (!list.length) return new Set();
  const r = await q(`SELECT file FROM evidence WHERE file IN (${list.map(() => '?').join(', ')})`, list);
  return new Set(r.map((x) => x.file));
}

// --- Avvio --------------------------------------------------------------------------
let ready = null;
function init() {
  if (!ready) {
    ready = (async () => {
      driver = KIND === 'postgres' ? pgDriver() : sqliteDriver();
      for (const sql of schema(driver.kind)) await driver.exec(sql);
      await importLegacy();
      return driver.describe();
    })().catch((err) => { ready = null; throw err; });
  }
  return ready;
}
async function close() { if (driver) await driver.close(); driver = null; ready = null; }

// Importazione una tantum dei dati salvati su file JSON dalle versioni precedenti.
async function importLegacy() {
  if (await getMeta('legacy_import')) return;
  const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  const counts = { scans: 0, testcases: 0, flows: 0, runs: 0, evidence: 0 };
  for (const name of ['scans', 'flows', 'runs']) {
    const dir = path.join(DATA_DIR, name);
    if (!fs.existsSync(dir) || !registry[name]) continue;
    const docs = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => read(path.join(dir, f))).filter((d) => d && d.id);
    await registry[name].putMany(docs);
    counts[name] = docs.length;
  }
  const tcs = read(path.join(DATA_DIR, 'testcases.json'));
  if (Array.isArray(tcs) && registry.testcases) {
    const docs = tcs.filter((t) => t && t.id);
    await registry.testcases.putMany(docs);
    counts.testcases = docs.length;
    const max = Math.max(0, ...docs.map((t) => Number((/^TC-(\d+)$/.exec(t.id) || [])[1]) || 0));
    if (max) await ensureSeqAtLeast('testcase', max);
  }
  const evDir = path.join(DATA_DIR, 'evidence');
  if (fs.existsSync(evDir)) {
    const byExt = Object.fromEntries(Object.entries(EVIDENCE_TYPES).map(([m, e]) => [e, m]));
    for (const f of fs.readdirSync(evDir)) {
      const m = /^(ev_[a-z0-9]+)\.([a-z0-9]+)$/i.exec(f);
      if (!m || !byExt[m[2]]) continue;
      const data = fs.readFileSync(path.join(evDir, f));
      await q('INSERT INTO evidence (id, file, mime, size, created_at, data) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING',
        [m[1], f, byExt[m[2]], data.length, fs.statSync(path.join(evDir, f)).mtime.toISOString(), data]);
      counts.evidence++;
    }
  }
  await setMeta('legacy_import', JSON.stringify({ at: new Date().toISOString(), ...counts }));
  if (Object.values(counts).some(Boolean)) console.log('Importati i dati dei file JSON precedenti:', counts);
}

module.exports = {
  query: (sql, params) => q(sql, params),
  DATA_DIR, KIND, init, close, newId, isSafeId, collection, nextSeq, ensureSeqAtLeast, getMeta, setMeta,
  saveEvidence, getEvidence, existingEvidence, EVIDENCE_TYPES,
  describe: () => (driver ? driver.describe() : KIND),
};
