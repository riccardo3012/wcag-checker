'use strict';
// Test di accesso e permessi: avvia il server su una porta libera con un database temporaneo.
// Con DATABASE_URL=postgres://… nell'ambiente usa PostgreSQL (le tabelle degli utenti vengono svuotate).
const { spawn } = require('child_process');
const assert = require('assert');
const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');

const SETUP_CODE = 'TESTCODE42';
let failures = 0;
async function check(name, fn) {
  try { await fn(); console.log('✓', name); } catch (e) { failures++; console.log('✗', name, '–', e.message); }
}
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wcag-auth-'));
  const pgUrl = process.env.DATABASE_URL || '';
  if (pgUrl) {
    const { Client } = require('pg');
    const c = new Client({ connectionString: pgUrl });
    await c.connect();
    await c.query('DROP TABLE IF EXISTS sessions; DROP TABLE IF EXISTS users;');
    await c.end();
  }
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, SETUP_CODE, ADMIN_USERNAME: '', ADMIN_PASSWORD: '', LOGIN_MAX_ATTEMPTS: '5' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  srv.stdout.on('data', (d) => { out += d; });
  srv.stderr.on('data', (d) => { out += d; });
  for (let i = 0; i < 100 && !out.includes('in ascolto'); i++) await new Promise((r) => setTimeout(r, 100));

  const call = async (method, p, { body, cookie, headers = {} } = {}) => {
    const h = { ...headers };
    if (body !== undefined) h['content-type'] = 'application/json';
    if (cookie) h.cookie = cookie;
    const res = await fetch(base + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    const sc = res.headers.get('set-cookie') || '';
    return { status: res.status, data, setCookie: sc, cookie: sc.split(';')[0] };
  };

  let admin;
  let editor;
  let viewer;
  await check('senza accesso le API rispondono 401 (scansioni, casi di test, evidenze)', async () => {
    for (const p of ['/api/scans', '/api/testcases', '/api/dashboard', '/api/users', '/evidence/ev_abc.png']) {
      assert.strictEqual((await call('GET', p)).status, 401, p);
    }
    assert.strictEqual((await call('POST', '/api/scan', { body: { url: 'https://example.com' } })).status, 401);
  });
  await check('primo avvio: /api/auth/me segnala la configurazione da fare', async () => {
    const r = await call('GET', '/api/auth/me');
    assert.strictEqual(r.status, 401);
    assert.strictEqual(r.data.setup, true);
    assert.ok(out.includes(SETUP_CODE), 'codice stampato nella console');
  });
  await check('configurazione: codice errato rifiutato, codice giusto crea l\'amministratore', async () => {
    assert.strictEqual((await call('POST', '/api/auth/setup', { body: { code: 'SBAGLIATO', username: 'ric', password: 'password-lunga' } })).status, 403);
    const r = await call('POST', '/api/auth/setup', { body: { code: SETUP_CODE.toLowerCase(), username: 'Ric', name: 'Ric', password: 'password-lunga' } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    assert.strictEqual(r.data.user.role, 'admin');
    assert.strictEqual(r.data.user.username, 'ric');
    assert.match(r.setCookie, /HttpOnly/i);
    assert.match(r.setCookie, /SameSite=Strict/i);
    admin = r.cookie;
    assert.strictEqual((await call('POST', '/api/auth/setup', { body: { code: SETUP_CODE, username: 'altro', password: 'password-lunga' } })).status, 409);
  });
  await check('l\'amministratore crea utenti; password corte e nomi doppi rifiutati', async () => {
    assert.strictEqual((await call('POST', '/api/users', { cookie: admin, body: { username: 'corta', role: 'editor', password: 'abc' } })).data.error, 'weak_password');
    assert.strictEqual((await call('POST', '/api/users', { cookie: admin, body: { username: 'Ric', role: 'editor', password: 'password-lunga' } })).data.error, 'user_exists');
    for (const [u, role] of [['anna', 'editor'], ['luca', 'viewer']]) {
      const r = await call('POST', '/api/users', { cookie: admin, body: { username: u, role, password: 'password-' + u } });
      assert.strictEqual(r.status, 200, JSON.stringify(r.data));
    }
    editor = (await call('POST', '/api/auth/login', { body: { username: 'anna', password: 'password-anna' } })).cookie;
    viewer = (await call('POST', '/api/auth/login', { body: { username: 'luca', password: 'password-luca' } })).cookie;
    assert.ok(editor && viewer);
  });
  await check('le password sono salvate con scrypt, mai in chiaro', async () => {
    if (pgUrl) return;
    const Database = require('better-sqlite3');
    const conn = new Database(path.join(dataDir, 'wcag-checker.db'), { readonly: true });
    const rows = conn.prepare('SELECT password FROM users').all();
    conn.close();
    assert.ok(rows.length === 3 && rows.every((r) => r.password.startsWith('scrypt$') && !r.password.includes('password-')));
  });
  await check('ruoli: il lettore consulta ma non salva; l\'editor salva ma non gestisce utenti', async () => {
    assert.strictEqual((await call('GET', '/api/scans', { cookie: viewer })).status, 200);
    assert.strictEqual((await call('POST', '/api/testcases', { cookie: viewer, body: { criterion: '1.1.1', title: 'x' } })).status, 403);
    assert.strictEqual((await call('DELETE', '/api/demo', { cookie: viewer })).status, 403);
    assert.strictEqual((await call('GET', '/api/users', { cookie: viewer })).status, 403);
    const tc = await call('POST', '/api/testcases', { cookie: editor, body: { criterion: '1.1.1', title: 'Prova' } });
    assert.strictEqual(tc.status, 200);
    assert.strictEqual(tc.data.createdBy, 'anna');
    assert.strictEqual((await call('GET', '/api/users', { cookie: editor })).status, 403);
    assert.strictEqual((await call('POST', '/api/users', { cookie: editor, body: { username: 'x1', role: 'admin', password: 'password-lunga' } })).status, 403);
  });
  await check('verifica guidata: un criterio alla volta, autore e data dal server, nessun esito perso', async () => {
    const report = { finalUrl: 'https://esempio.it/', title: 'Esempio', violations: [], incomplete: [], scannedAt: new Date().toISOString(),
      checklist: { '1.1.1': { s: 'pass', note: 'ok', by: 'falso', at: '2000-01-01T00:00:00.000Z' } } };
    const saved = await call('POST', '/api/scans', { cookie: editor, body: { report, name: 'Checklist' } });
    assert.strictEqual(saved.status, 200);
    const id = saved.data.id;
    const first = (await call('GET', '/api/scans/' + id, { cookie: editor })).data.checklist['1.1.1'];
    assert.strictEqual(first.by, 'anna');
    assert.notStrictEqual(first.at, '2000-01-01T00:00:00.000Z');
    // due persone salvano criteri diversi nello stesso momento (copie diverse dello stesso report)
    const put = (cookie, c, body) => call('PUT', `/api/scans/${id}/checklist/${c}`, { cookie, body });
    const [a, b] = await Promise.all([put(admin, '2.4.7', { s: 'fail', note: 'focus invisibile', by: 'falso' }), put(editor, '1.4.3', { s: 'pass', note: '' })]);
    assert.strictEqual(a.status, 200); assert.strictEqual(b.status, 200);
    let cl = (await call('GET', '/api/scans/' + id, { cookie: editor })).data.checklist;
    assert.deepStrictEqual(Object.keys(cl).sort(), ['1.1.1', '1.4.3', '2.4.7']);
    assert.strictEqual(cl['2.4.7'].by, 'Ric');
    assert.strictEqual(cl['1.4.3'].by, 'anna');
    // il vecchio salvataggio dell'intera checklist non sovrascrive più nulla
    await call('PATCH', '/api/scans/' + id, { cookie: editor, body: { checklist: { '3.1.1': { s: 'pass' } } } });
    // cancellazione di un criterio, valori non validi e permessi
    assert.strictEqual((await put(editor, '1.4.3', { s: null })).status, 200);
    assert.strictEqual((await put(editor, '1.4.3', { s: 'forse' })).status, 400);
    assert.strictEqual((await put(editor, 'abc', { s: 'pass' })).status, 400);
    assert.strictEqual((await put(viewer, '1.4.3', { s: 'pass' })).status, 403);
    cl = (await call('GET', '/api/scans/' + id, { cookie: editor })).data.checklist;
    assert.deepStrictEqual(Object.keys(cl).sort(), ['1.1.1', '2.4.7']);
  });
  await check('verifica guidata: revisione dell\'esito, una modifica basata su una versione vecchia viene rifiutata', async () => {
    const report = { finalUrl: 'https://esempio.it/rev', title: 'Rev', violations: [], incomplete: [], scannedAt: new Date().toISOString() };
    const id = (await call('POST', '/api/scans', { cookie: editor, body: { report, name: 'Rev' } })).data.id;
    const put = (cookie, body) => call('PUT', `/api/scans/${id}/checklist/1.3.1`, { cookie, body });
    const first = await put(editor, { s: 'pass', note: '', baseRev: 0 });
    assert.strictEqual(first.status, 200);
    const r0 = first.data.entry.rev;
    // il collega segna "fallito" partendo dalla stessa revisione
    const mate = await put(admin, { s: 'fail', note: 'manca la struttura', baseRev: r0 });
    assert.strictEqual(mate.status, 200);
    assert.ok(mate.data.entry.rev > r0);
    // il primo browser, ancora sulla revisione vecchia, prova a riscrivere: rifiutato, resta l'esito del collega
    const stale = await put(editor, { s: 'pass', note: '', baseRev: r0 });
    assert.strictEqual(stale.status, 409);
    assert.strictEqual(stale.data.entry.s, 'fail');
    const cl = (await call('GET', '/api/scans/' + id, { cookie: editor })).data.checklist['1.3.1'];
    assert.deepStrictEqual([cl.s, cl.note, cl.by], ['fail', 'manca la struttura', 'Ric']);
    // cancellazione con revisione vecchia: rifiutata; con quella giusta: accettata
    assert.strictEqual((await put(editor, { s: null, baseRev: r0 })).status, 409);
    assert.strictEqual((await put(editor, { s: null, baseRev: cl.rev })).status, 200);
    // ricreato dopo la cancellazione: chi aveva la revisione cancellata non lo sovrascrive
    const again = await put(admin, { s: 'na', note: '', baseRev: 0 });
    assert.strictEqual(again.status, 200);
    assert.strictEqual((await put(editor, { s: 'pass', baseRev: cl.rev })).status, 409);
  });
  await check('verifica guidata: una checklist completa WCAG 2.2 (A, AA, AAA) conserva tutti gli 86 esiti', async () => {
    require('../public/wcag-data.js');
    const all = globalThis.WCAG_DATA.criteriaFor('2.2', ['A', 'AA', 'AAA']);
    assert.strictEqual(all.length, 86);
    const checklist = Object.fromEntries(all.map((c) => [c, { s: 'pass', note: '' }]));
    checklist['9.9.9'] = { s: 'pass' }; // fuori catalogo: scartato
    checklist['4.1.1'] = { s: 'pass' }; // obsoleto in 2.2: scartato
    const report = { finalUrl: 'https://esempio.it/tutto', title: 'Tutto', standard: 'WCAG 2.2 A/AA/AAA', violations: [], incomplete: [],
      scannedAt: new Date().toISOString(), profile: { version: '2.2', levels: ['A', 'AA', 'AAA'] }, checklist };
    const saved = await call('POST', '/api/scans', { cookie: editor, body: { report, name: 'Completa' } });
    const cl = (await call('GET', '/api/scans/' + saved.data.id, { cookie: editor })).data.checklist;
    assert.strictEqual(Object.keys(cl).length, 86);
    assert.ok(!cl['9.9.9'] && !cl['4.1.1']);
    assert.strictEqual((await call('PUT', `/api/scans/${saved.data.id}/checklist/4.1.1`, { cookie: editor, body: { s: 'pass' } })).status, 400);
    assert.strictEqual((await call('PUT', `/api/scans/${saved.data.id}/checklist/2.5.5`, { cookie: editor, body: { s: 'fail' } })).status, 200);
  });
  await check('richieste da un altro sito (CSRF) rifiutate', async () => {
    const r = await call('POST', '/api/testcases', { cookie: editor, headers: { origin: 'https://sito-malevolo.example' }, body: { criterion: '1.1.1', title: 'x' } });
    assert.strictEqual(r.status, 403);
    assert.strictEqual(r.data.error, 'bad_origin');
    assert.strictEqual((await call('POST', '/api/testcases', { cookie: editor, headers: { origin: base }, body: { criterion: '1.1.1', title: 'ok' } })).status, 200);
  });
  await check('resta sempre almeno un amministratore attivo', async () => {
    const users = (await call('GET', '/api/users', { cookie: admin })).data;
    const me = users.find((u) => u.username === 'ric');
    assert.strictEqual((await call('PATCH', '/api/users/' + me.id, { cookie: admin, body: { role: 'editor' } })).data.error, 'last_admin');
    assert.strictEqual((await call('DELETE', '/api/users/' + me.id, { cookie: admin })).data.error, 'cannot_delete_self');
  });
  await check('cambio ruolo o reset password chiudono le sessioni dell\'utente', async () => {
    const users = (await call('GET', '/api/users', { cookie: admin })).data;
    const luca = users.find((u) => u.username === 'luca');
    assert.strictEqual((await call('PATCH', '/api/users/' + luca.id, { cookie: admin, body: { password: 'nuova-password' } })).status, 200);
    assert.strictEqual((await call('GET', '/api/scans', { cookie: viewer })).status, 401);
    assert.strictEqual((await call('POST', '/api/auth/login', { body: { username: 'luca', password: 'password-luca' } })).status, 401);
    viewer = (await call('POST', '/api/auth/login', { body: { username: 'luca', password: 'nuova-password' } })).cookie;
    assert.strictEqual((await call('GET', '/api/scans', { cookie: viewer })).status, 200);
    await call('PATCH', '/api/users/' + luca.id, { cookie: admin, body: { active: false } });
    assert.strictEqual((await call('GET', '/api/scans', { cookie: viewer })).status, 401);
    assert.strictEqual((await call('POST', '/api/auth/login', { body: { username: 'luca', password: 'nuova-password' } })).status, 401);
  });
  await check('cambio della propria password: serve quella attuale', async () => {
    assert.strictEqual((await call('POST', '/api/auth/password', { cookie: editor, body: { current: 'sbagliata', password: 'altra-password' } })).data.error, 'wrong_password');
    assert.strictEqual((await call('POST', '/api/auth/password', { cookie: editor, body: { current: 'password-anna', password: 'altra-password' } })).status, 200);
    assert.strictEqual((await call('GET', '/api/scans', { cookie: editor })).status, 200, 'la sessione corrente resta valida');
  });
  await check('logout: il cookie non vale più', async () => {
    assert.strictEqual((await call('POST', '/api/auth/logout', { cookie: editor })).status, 200);
    assert.strictEqual((await call('GET', '/api/scans', { cookie: editor })).status, 401);
  });
  await check('troppi tentativi sbagliati: blocco temporaneo (429)', async () => {
    let last;
    for (let i = 0; i < 6; i++) last = await call('POST', '/api/auth/login', { body: { username: 'anna', password: 'sbagliata' + i } });
    assert.strictEqual(last.status, 429);
    assert.strictEqual((await call('POST', '/api/auth/login', { body: { username: 'anna', password: 'altra-password' } })).status, 429);
  });

  srv.kill('SIGTERM');
  await new Promise((r) => srv.once('exit', r));
  console.log(failures ? `\n${failures} test di accesso NON superati.` : '\nTutti i test di accesso superati.');
  if (failures) console.log(out);
  process.exit(failures ? 1 : 0);
})();
