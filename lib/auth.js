'use strict';

/*
 * Autenticazione e utenti.
 * - Password salvate con scrypt (sale casuale per utente), mai in chiaro.
 * - Sessione in un cookie HttpOnly + SameSite=Strict; nel database c'è solo l'impronta SHA-256 del token.
 * - Ruoli: admin (tutto + gestione utenti), editor (scansioni, salvataggi, casi di test, flussi),
 *   viewer (consultazione: vede i dati e può fare scansioni, ma non salva né modifica).
 * - Primo avvio: se non ci sono utenti, il server stampa un codice di configurazione nella console;
 *   serve per creare il primo amministratore dall'interfaccia (oppure ADMIN_USERNAME / ADMIN_PASSWORD).
 */
const crypto = require('crypto');
const { promisify } = require('util');
const db = require('./db');

const scrypt = promisify(crypto.scrypt);
const ROLES = ['admin', 'editor', 'viewer'];
const COOKIE = 'wcag_session';
const SESSION_DAYS = Math.max(1, Number(process.env.SESSION_DAYS) || 7);
const MIN_PASSWORD = 8;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };

const userError = (code, status = 422) => Object.assign(new Error(code), { userFacing: true, code, status });
const now = () => new Date().toISOString();
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// --- Password --------------------------------------------------------------------------
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}
async function verifyPassword(pw, stored) {
  const m = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([^$]+)\$([^$]+)$/.exec(stored || '');
  if (!m) return false;
  const expected = Buffer.from(m[5], 'base64');
  const key = await scrypt(String(pw), Buffer.from(m[4], 'base64'), expected.length, { N: +m[1], r: +m[2], p: +m[3] });
  return crypto.timingSafeEqual(key, expected);
}
// Hash fittizio: anche per un utente inesistente il login impiega lo stesso tempo.
let dummyHash = null;
const getDummy = async () => (dummyHash = dummyHash || await hashPassword(crypto.randomBytes(12).toString('hex')));

function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD) throw userError('weak_password');
  if (pw.length > 200) throw userError('weak_password');
}
function cleanUsername(u) {
  const v = typeof u === 'string' ? u.trim().toLowerCase() : '';
  if (!/^[a-z0-9][a-z0-9._@-]{1,63}$/.test(v)) throw userError('bad_username');
  return v;
}
const cleanName = (n) => (typeof n === 'string' ? n.trim().slice(0, 120) : '');

// --- Utenti ----------------------------------------------------------------------------
const publicUser = (r) => r && ({
  id: r.id, username: r.username, name: r.name || r.username, role: r.role, active: !!Number(r.active),
  createdAt: r.created_at, lastLogin: r.last_login || null,
});

async function countUsers() { const r = await db.query('SELECT COUNT(*) AS n FROM users'); return Number(r[0].n); }
async function activeAdmins(exceptId = '') {
  const r = await db.query("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id <> ?", [exceptId]);
  return Number(r[0].n);
}
async function listUsers() {
  return (await db.query('SELECT * FROM users ORDER BY username')).map(publicUser);
}
async function getUserRow(id) {
  if (typeof id !== 'string') return null;
  const r = await db.query('SELECT * FROM users WHERE id = ?', [id]);
  return r[0] || null;
}

async function createUser({ username, name, role, password }) {
  const u = cleanUsername(username);
  if (!ROLES.includes(role)) throw userError('bad_role');
  checkPassword(password);
  if ((await db.query('SELECT id FROM users WHERE username = ?', [u])).length) throw userError('user_exists');
  const row = { id: db.newId('usr'), username: u, name: cleanName(name) || u, role, password: await hashPassword(password), ts: now() };
  try {
    await db.query('INSERT INTO users (id, username, name, role, password, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
      [row.id, row.username, row.name, row.role, row.password, row.ts, row.ts]);
  } catch (err) {
    if (/unique|duplicate/i.test(err.message)) throw userError('user_exists');
    throw err;
  }
  return publicUser(await getUserRow(row.id));
}

// Modifica da parte di un amministratore. Non si può lasciare l'app senza amministratori attivi.
async function updateUser(id, input, actor) {
  const row = await getUserRow(id);
  if (!row) return null;
  const next = { name: row.name, role: row.role, active: Number(row.active) };
  if (typeof input.name === 'string') next.name = cleanName(input.name) || row.username;
  if (input.role !== undefined) { if (!ROLES.includes(input.role)) throw userError('bad_role'); next.role = input.role; }
  if (typeof input.active === 'boolean') next.active = input.active ? 1 : 0;
  const losesAdmin = row.role === 'admin' && Number(row.active) === 1 && (next.role !== 'admin' || !next.active);
  if (losesAdmin && !(await activeAdmins(id))) throw userError('last_admin');
  if (actor && actor.id === id && !next.active) throw userError('cannot_disable_self');
  await db.query('UPDATE users SET name = ?, role = ?, active = ?, updated_at = ? WHERE id = ?', [next.name, next.role, next.active, now(), id]);
  if (typeof input.password === 'string' && input.password) await setPassword(id, input.password);
  // Ruolo cambiato o utente disattivato: le sessioni aperte vanno chiuse.
  if (!next.active || next.role !== row.role) await db.query('DELETE FROM sessions WHERE user_id = ?', [id]);
  return publicUser(await getUserRow(id));
}

async function setPassword(id, password, { keepSession = null } = {}) {
  checkPassword(password);
  await db.query('UPDATE users SET password = ?, updated_at = ? WHERE id = ?', [await hashPassword(password), now(), id]);
  // Password cambiata: chiude le altre sessioni dell'utente.
  if (keepSession) await db.query('DELETE FROM sessions WHERE user_id = ? AND id <> ?', [id, keepSession]);
  else await db.query('DELETE FROM sessions WHERE user_id = ?', [id]);
}

async function deleteUser(id, actor) {
  const row = await getUserRow(id);
  if (!row) return false;
  if (actor && actor.id === id) throw userError('cannot_delete_self');
  if (row.role === 'admin' && Number(row.active) === 1 && !(await activeAdmins(id))) throw userError('last_admin');
  await db.query('DELETE FROM sessions WHERE user_id = ?', [id]);
  await db.query('DELETE FROM users WHERE id = ?', [id]);
  return true;
}

async function changeOwnPassword(user, current, next, sessionId) {
  const row = await getUserRow(user.id);
  if (!row || !(await verifyPassword(current, row.password))) throw userError('wrong_password');
  await setPassword(user.id, next, { keepSession: sessionId });
}

// --- Sessioni --------------------------------------------------------------------------
async function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const t = now();
  const exp = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await db.query('INSERT INTO sessions (id, user_id, created_at, expires_at, last_seen) VALUES (?, ?, ?, ?, ?)', [sha256(token), userId, t, exp, t]);
  await db.query('UPDATE users SET last_login = ? WHERE id = ?', [t, userId]);
  return { token, expires: exp };
}

// Sessioni scadute: pulizia periodica.
let lastSweep = 0;
async function sweep() {
  if (Date.now() - lastSweep < 3600e3) return;
  lastSweep = Date.now();
  await db.query('DELETE FROM sessions WHERE expires_at < ?', [now()]).catch(() => {});
}

async function sessionUser(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const sid = sha256(token);
  const r = await db.query(`SELECT s.id AS sid, s.expires_at, s.last_seen, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`, [sid]);
  const row = r[0];
  if (!row || row.expires_at < now() || Number(row.active) !== 1) return null;
  // Scadenza "scorrevole": rinnovata al massimo una volta l'ora.
  if (Date.now() - Date.parse(row.last_seen) > 3600e3) {
    const exp = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
    await db.query('UPDATE sessions SET last_seen = ?, expires_at = ? WHERE id = ?', [now(), exp, sid]).catch(() => {});
  }
  sweep();
  return { ...publicUser(row), sessionId: sid };
}

// --- Tentativi di accesso (limite contro i tentativi a forza bruta) ------------------------
const FAIL_WINDOW = 15 * 60e3;
const MAX_FAILS = Number(process.env.LOGIN_MAX_ATTEMPTS) || 10;
const failures = new Map();
const failKey = (k) => { const f = failures.get(k); return f && Date.now() - f.first < FAIL_WINDOW ? f : null; };
function noteFailure(k) {
  const f = failKey(k) || { first: Date.now(), n: 0 };
  f.n++;
  failures.set(k, f);
  if (failures.size > 10000) for (const [key, v] of failures) if (Date.now() - v.first > FAIL_WINDOW) failures.delete(key);
}
const blocked = (keys) => keys.some((k) => (failKey(k)?.n || 0) >= MAX_FAILS);

async function login(username, password, ip) {
  const u = typeof username === 'string' ? username.trim().toLowerCase().slice(0, 64) : '';
  const keys = ['ip:' + ip, 'user:' + u];
  if (blocked(keys)) throw userError('too_many_attempts', 429);
  const row = u ? (await db.query('SELECT * FROM users WHERE username = ?', [u]))[0] : null;
  const ok = await verifyPassword(String(password || ''), row ? row.password : await getDummy());
  if (!row || !ok || Number(row.active) !== 1) {
    keys.forEach(noteFailure);
    throw userError('bad_login', 401);
  }
  keys.forEach((k) => failures.delete(k));
  return { user: publicUser(row), ...(await createSession(row.id)) };
}
async function logout(sessionId) { if (sessionId) await db.query('DELETE FROM sessions WHERE id = ?', [sessionId]); }

// --- Primo avvio ----------------------------------------------------------------------------
let setupCode = null;
async function prepareSetup() {
  if (await countUsers()) { setupCode = null; return null; }
  const { ADMIN_USERNAME, ADMIN_PASSWORD } = process.env;
  if (ADMIN_USERNAME && ADMIN_PASSWORD) {
    await createUser({ username: ADMIN_USERNAME, name: ADMIN_USERNAME, role: 'admin', password: ADMIN_PASSWORD });
    console.log(`Creato l'amministratore "${ADMIN_USERNAME.trim().toLowerCase()}" (ADMIN_USERNAME).`);
    return null;
  }
  setupCode = process.env.SETUP_CODE || crypto.randomBytes(5).toString('hex').toUpperCase();
  return setupCode;
}
async function needsSetup() { return !(await countUsers()); }
async function completeSetup({ code, username, name, password }) {
  if (!(await needsSetup())) throw userError('setup_done', 409);
  const a = Buffer.from(String(code || '').trim().toUpperCase());
  const b = Buffer.from(String(setupCode || ''));
  if (!setupCode || a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw userError('bad_setup_code', 403);
  const user = await createUser({ username, name, role: 'admin', password });
  setupCode = null;
  return user;
}

// --- Middleware Express -----------------------------------------------------------------------
function readCookie(req, name) {
  const h = req.headers.cookie || '';
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return null; }
    }
  }
  return null;
}
const secureCookie = (req) => process.env.COOKIE_SECURE === '1' || (process.env.COOKIE_SECURE !== '0' && req.secure);
function setSessionCookie(req, res, token, expires) {
  const parts = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Expires=${new Date(expires).toUTCString()}`];
  if (secureCookie(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
function clearSessionCookie(req, res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureCookie(req) ? '; Secure' : ''}`);
}

// Richieste che modificano dati: devono arrivare dalla stessa origine (protezione CSRF in aggiunta a SameSite).
function sameOrigin(req) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  const origin = req.headers.origin;
  if (origin) {
    try { return new URL(origin).host === req.headers.host; } catch { return false; }
  }
  const site = req.headers['sec-fetch-site'];
  return !site || site === 'same-origin' || site === 'none';
}

// Carica l'utente della sessione (se c'è) in req.user.
function attachUser() {
  return async (req, res, next) => {
    try {
      const token = readCookie(req, COOKIE);
      req.user = token ? await sessionUser(token) : null;
      next();
    } catch (err) { next(err); }
  };
}

const RANK = { viewer: 1, editor: 2, admin: 3 };
const hasRole = (user, role) => !!user && RANK[user.role] >= RANK[role];

module.exports = {
  ROLES, COOKIE, MIN_PASSWORD, hashPassword, verifyPassword, createUser, updateUser, deleteUser, listUsers, setPassword,
  changeOwnPassword, login, logout, sessionUser, prepareSetup, needsSetup, completeSetup, countUsers,
  attachUser, sameOrigin, hasRole, setSessionCookie, clearSessionCookie, readCookie, cleanUsername,
};
