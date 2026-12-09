'use strict';
// Test dei controlli WCAG 2.2 e dei documenti collegati (PDF).
process.env.ALLOW_PRIVATE_HOSTS = '1';
process.env.MAX_LINKED_DOC_MB = '2'; // limite basso per provare l'interruzione del download
const http = require('http');
const assert = require('assert');
const { PDFDocument, StandardFonts, PDFName } = require('pdf-lib');
const { scan } = require('../lib/scanner');
const { closeBrowsers } = require('../lib/browser');
const { analyzePdf } = require('../lib/documents');
const { sanitizeReport } = require('../lib/report-schema');

let failures = 0;
async function check(name, fn) {
  try { await fn(); console.log('✓', name); } catch (e) { failures++; console.log('✗', name, '–', e.message); }
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
async function makePdfs() {
  const plain = await PDFDocument.create();
  const p1 = plain.addPage();
  p1.drawText('Relazione annuale', { font: await plain.embedFont(StandardFonts.Helvetica), x: 50, y: 700 });

  const tagged = await PDFDocument.create();
  tagged.addPage().drawText('Bilancio', { font: await tagged.embedFont(StandardFonts.Helvetica), x: 50, y: 700 });
  tagged.setTitle('Bilancio 2026', { showInWindowTitleBar: true });
  tagged.setLanguage('it-IT');
  tagged.catalog.set(PDFName.of('StructTreeRoot'), tagged.context.obj({ Type: 'StructTreeRoot' }));
  tagged.catalog.set(PDFName.of('MarkInfo'), tagged.context.obj({ Marked: true }));

  const scanned = await PDFDocument.create();
  scanned.addPage().drawImage(await scanned.embedPng(PNG), { x: 0, y: 0, width: 500, height: 700 });
  scanned.setTitle('Modulo scansionato');

  // Solo un'immagine, ma con un font dichiarato nelle risorse e mai usato
  const fontOnly = await PDFDocument.create();
  const fp = fontOnly.addPage();
  fp.drawImage(await fontOnly.embedPng(PNG), { x: 0, y: 0, width: 500, height: 700 });
  const unused = await fontOnly.embedFont(StandardFonts.Helvetica);
  fp.node.setFontDictionary(PDFName.of('F9'), unused.ref);

  // Pagina 1 con testo, pagina 2 solo immagine
  const mixed = await PDFDocument.create();
  mixed.addPage().drawText('Introduzione', { font: await mixed.embedFont(StandardFonts.Helvetica), x: 50, y: 700 });
  mixed.addPage().drawImage(await mixed.embedPng(PNG), { x: 0, y: 0, width: 500, height: 700 });
  const long = await PDFDocument.create();
  const img = await long.embedPng(PNG);
  for (let i = 0; i < 50; i++) long.addPage().drawImage(img, { x: 0, y: 0, width: 500, height: 700 });
  long.addPage().drawText('Testo a pagina 51', { font: await long.embedFont(StandardFonts.Helvetica), x: 50, y: 700 });
  // stesso contenuto di "plain" ma cifrato (dizionario /Encrypt): lingua e titolo non leggibili
  const enc = await PDFDocument.create();
  enc.addPage().drawText('Relazione annuale', { font: await enc.embedFont(StandardFonts.Helvetica), x: 50, y: 700 });
  enc.context.trailerInfo.Encrypt = enc.context.register(enc.context.obj({ Filter: 'Standard', V: 1, R: 2, P: -4 }));
  return { encrypted: Buffer.from(await enc.save({ useObjectStreams: false })), long: Buffer.from(await long.save()), plain: Buffer.from(await plain.save()), tagged: Buffer.from(await tagged.save()), scanned: Buffer.from(await scanned.save()),
    fontOnly: Buffer.from(await fontOnly.save()), mixed: Buffer.from(await mixed.save()) };
}

const HTML = `<!doctype html>
<html lang="it"><head><title>WCAG 2.2</title>
<style>
  header.top { position: fixed; top: 0; left: 0; right: 0; height: 120px; background: #036; color: #fff; z-index: 10; }
  .under { position: absolute; top: 30px; left: 20px; }
  .tiny { width: 12px; height: 12px; padding: 0; margin: 0; border: 0; background: #333; }
  main { margin-top: 160px; }
</style></head>
<body>
<header class="top"><span>Intestazione fissa</span></header>
<a class="under" href="#nascosto">Link coperto</a>
<main>
  <h1>Prova</h1>
  <form>
    <label for="u">Utente</label> <input id="u" name="u" autocomplete="username">
    <label for="p1">Password</label> <input id="p1" type="password" onpaste="return false">
  </form>
  <form>
    <label for="p2">PIN</label> <input id="p2" type="password" autocomplete="off">
  </form>
  <div><button class="tiny" aria-label="Uno"></button><button class="tiny" aria-label="Due"></button></div>
  <ul><li draggable="true">Trascinami</li></ul>
  <ul>
    <li><a href="/doc/relazione.pdf">Relazione (PDF)</a></li>
    <li><a href="/doc/bilancio.pdf">Bilancio (PDF)</a></li>
    <li><a href="/doc/modulo.pdf">Modulo (PDF)</a></li>
    <li><a href="/doc/regolamento.docx">Regolamento (Word)</a></li>
  </ul>
  <label for="sel">Ordina</label> <select id="sel"><option>Data</option><option>Nome</option></select>
  <a href="/doc/enorme.pdf" class="tiny-link" style="font-size:10px">Archivio</a>
  <p><a href="/doc/altrove.pdf">Allegato su altro dominio</a></p>
</main>
</body></html>`;

(async () => {
  const pdfs = await makePdfs();
  const big = { sent: 0, closed: false };
  const net = { fail503: false, encrypt: false, cookieAt: {} };
  const srv = http.createServer((q, r) => {
    const files = { '/doc/relazione.pdf': pdfs.plain, '/doc/bilancio.pdf': pdfs.tagged, '/doc/modulo.pdf': pdfs.scanned };
    net.cookieAt[q.headers.host + q.url] = q.headers.cookie || '';
    if (q.url === '/doc/relazione.pdf' && net.encrypt) { r.setHeader('content-type', 'application/pdf'); return r.end(pdfs.encrypted); }
    if (q.url === '/doc/modulo.pdf' && net.fail503) { r.statusCode = 503; return r.end('busy'); }
    if (q.url === '/doc/altrove.pdf') { r.statusCode = 302; r.setHeader('location', `http://localhost:${srv.address().port}/doc/esterno.pdf`); return r.end(); }
    if (q.url === '/doc/esterno.pdf') { r.setHeader('content-type', 'application/pdf'); return r.end(pdfs.plain); }
    if (files[q.url]) { r.setHeader('content-type', 'application/pdf'); return r.end(files[q.url]); }
    if (q.url === '/doc/enorme.pdf') { // 50 MB senza content-length: il download deve fermarsi al limite
      r.setHeader('content-type', 'application/pdf');
      big.sent = 0;
      const chunk = Buffer.alloc(256 * 1024, 32);
      chunk.write('%PDF-1.7\n');
      const pump = () => {
        while (big.sent < 50 * 1048576) {
          big.sent += chunk.length;
          if (!r.write(chunk)) return r.once('drain', pump);
        }
        return r.end();
      };
      r.on('close', () => { big.closed = true; });
      return pump();
    }
    if (q.url === '/doc/regolamento.docx') { r.setHeader('content-type', 'application/octet-stream'); return r.end('PK'); }
    r.setHeader('content-type', 'text/html');
    r.setHeader('set-cookie', 'sessione=segreta; Path=/');
    return r.end(HTML);
  });
  await new Promise((res) => srv.listen(0, '127.0.0.1', res));
  const url = `http://127.0.0.1:${srv.address().port}/`;

  await check('analisi PDF: taggato, lingua, titolo, solo immagini', async () => {
    const a = await analyzePdf(pdfs.plain);
    assert.deepStrictEqual([a.tagged, a.lang, a.title, a.hasText, a.imageOnly], [false, null, null, true, false]);
    const b = await analyzePdf(pdfs.tagged);
    assert.deepStrictEqual([b.tagged, b.lang, b.title, b.displayTitle, b.hasText], [true, 'it-IT', 'Bilancio 2026', true, true]);
    const c = await analyzePdf(pdfs.scanned);
    assert.deepStrictEqual([c.imageOnly, c.hasText], [true, false]);
  });
  await check('PDF: un font dichiarato ma non usato non è testo', async () => {
    const f = await analyzePdf(pdfs.fontOnly);
    assert.deepStrictEqual([f.imageOnly, f.hasText, f.textPages], [true, false, 0]);
  });
  await check('PDF: testo estraibile pagina per pagina', async () => {
    const m = await analyzePdf(pdfs.mixed);
    assert.deepStrictEqual([m.hasText, m.imageOnly, m.partlyImage, m.pagesNoText, m.pagesChecked], [true, false, true, [2], 2]);
  });
  await check('PDF letto in parte (50 pagine su 51): nessun giudizio "solo immagini" sull\'intero documento', async () => {
    const l = await analyzePdf(pdfs.long);
    assert.deepStrictEqual([l.pages, l.pagesChecked, l.textComplete, l.imageOnly, l.partlyImage, l.hasText], [51, 50, false, false, true, null]);
    assert.strictEqual(l.pagesNoText.length, 50);
  });
  await check('PDF con una pagina non leggibile: testo non verificato per intero', async () => {
    const d = await PDFDocument.create();
    const pg = d.addPage();
    const bad = d.context.flateStream('x');
    bad.dict.set(PDFName.of('Filter'), PDFName.of('JBIG2Decode')); // filtro non supportato per un flusso di contenuto
    pg.node.set(PDFName.of('Contents'), d.context.register(bad));
    const u = await analyzePdf(Buffer.from(await d.save()));
    assert.deepStrictEqual([u.pages, u.unreadablePages, u.textComplete, u.imageOnly, u.hasText], [1, 1, false, false, null]);
  });
  await check('PDF: lettura del flusso di contenuto (stringhe, array, immagini inline)', () => {
    const { scanContent } = require('../lib/pdf-text');
    const ops = [];
    scanContent('BT /F1 12 Tf (Ciao \\(mondo\\)) Tj [(A) -20 <0042>] TJ ET BI /W 2 /H 2 ID \x00\x01EI x EI Q', (op, a) => ops.push([op, a.length]));
    assert.deepStrictEqual(ops.map((o) => o[0]), ['BT', 'Tf', 'Tj', 'TJ', 'ET', 'BI', 'inline-image', 'Q']);
  });
  await check('PDF: font Type0 Identity-H senza ToUnicode = testo non estraibile', async () => {
    const { fontInfo } = require('../lib/pdf-text');
    const d = await PDFDocument.create();
    assert.strictEqual(fontInfo(d.context.obj({ Type: 'Font', Subtype: 'Type0', Encoding: 'Identity-H' })).extractable, false);
    assert.strictEqual(fontInfo(d.context.obj({ Type: 'Font', Subtype: 'Type0', Encoding: 'Identity-H', ToUnicode: d.context.obj([]) })).extractable, true);
    assert.strictEqual(fontInfo(d.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' })).extractable, true);
  });

  let r;
  await check('scansione WCAG 2.2 con documenti', async () => {
    r = await scan(url, { version: '2.2', documents: true, wcag22Checks: true });
    assert.strictEqual(r.standard, 'WCAG 2.2 A/AA');
  });
  const ids = (list) => new Set((list || []).map((x) => x.id));
  const rule = (id) => (r ? [...r.violations, ...r.incomplete].find((x) => x.id === id) : null);
  await check('2.5.8 dimensione del bersaglio (axe target-size)', () => {
    assert.ok(ids(r.violations).has('target-size'));
    assert.ok(rule('target-size').criteria.includes('2.5.8'));
  });
  await check('2.4.11 focus coperto dall\'intestazione fissa', () => {
    const v = r.violations.find((x) => x.id === 'wcag22-focus-obscured');
    assert.ok(v, 'regola assente');
    assert.ok(v.nodes.some((n) => /Link coperto/.test(n.html)));
    assert.ok(v.nodes.every((n) => !/Utente|Password/.test(n.html)), 'falsi positivi');
  });
  await check('3.3.8 incolla bloccato (violazione) e autocomplete="off" (da verificare)', () => {
    const v = r.violations.find((x) => x.id === 'wcag22-paste-blocked');
    assert.ok(v && v.nodes.length === 1 && /p1/.test(v.nodes[0].html));
    const i = r.incomplete.find((x) => x.id === 'wcag22-autocomplete-off');
    assert.ok(i && /p2/.test(i.nodes[0].html));
  });
  await check('2.5.7 elemento trascinabile da verificare', () => assert.ok(ids(r.incomplete).has('wcag22-dragging')));
  await check('PDF collegati: problemi segnalati sui link giusti', () => {
    const on = (id) => (rule(id) ? rule(id).nodes.map((n) => (/href="([^"]+)"/.exec(n.html) || [])[1]).filter((h) => h !== '/doc/altrove.pdf') : []);
    assert.deepStrictEqual(on('pdf-untagged').sort(), ['/doc/modulo.pdf', '/doc/relazione.pdf']);
    assert.deepStrictEqual(on('pdf-no-lang').sort(), ['/doc/modulo.pdf', '/doc/relazione.pdf']);
    assert.deepStrictEqual(on('pdf-no-title'), ['/doc/relazione.pdf']);
    assert.deepStrictEqual(on('pdf-image-only'), ['/doc/modulo.pdf']);
    assert.deepStrictEqual(on('pdf-title-hidden'), ['/doc/modulo.pdf']);
    assert.deepStrictEqual(on('doc-manual-check').sort(), ['/doc/enorme.pdf', '/doc/regolamento.docx']);
    assert.strictEqual(r.documents.length, 6);
    assert.ok(r.documents.find((d) => /bilancio/.test(d.url)).tagged);
  });
  await check('cookie del sito: inviati al PDF dello stesso dominio, NON dopo un redirect verso un altro dominio', () => {
    const port = srv.address().port;
    assert.match(net.cookieAt[`127.0.0.1:${port}/doc/relazione.pdf`], /sessione=segreta/);
    assert.match(net.cookieAt[`127.0.0.1:${port}/doc/altrove.pdf`], /sessione=segreta/);
    assert.strictEqual(net.cookieAt[`localhost:${port}/doc/esterno.pdf`], '', 'cookie inviati a un altro dominio');
  });
  await check('confronto: PDF irraggiungibile (HTTP 503) = "non verificato", non risolto', async () => {
    const { compareReports } = require('../lib/compare');
    net.fail503 = true;
    const r2 = await scan(url, { version: '2.2', documents: true, wcag22Checks: true });
    net.fail503 = false;
    const d = r2.documents.find((x) => /modulo/.test(x.url));
    assert.deepStrictEqual([d.status, d.httpStatus], ['error', 503]);
    const a = sanitizeReport(JSON.parse(JSON.stringify(r)));
    const b = sanitizeReport(JSON.parse(JSON.stringify(r2)));
    assert.strictEqual(b.documents.find((x) => /modulo/.test(x.url)).httpStatus, 503);
    const c = compareReports(a, b);
    const img = c.rules.find((x) => x.id === 'pdf-image-only');
    assert.strictEqual(img.status, 'not_verified');
    assert.strictEqual(img.fixed.length, 0);
    assert.deepStrictEqual([img.unverified[0].side, img.unverified[0].httpStatus], ['after', 503]);
    // pdf-untagged: relazione ancora presente, modulo non verificabile → non "migliorata"
    const unt = c.rules.find((x) => x.id === 'pdf-untagged');
    assert.strictEqual(unt.status, 'unchanged');
    assert.strictEqual(unt.unverified.length, 1);
    assert.ok(!c.rules.some((x) => x.status === 'fixed' || x.status === 'improved'), c.rules.filter((x) => ['fixed', 'improved'].includes(x.status)).map((x) => x.id).join());
    // al contrario: prima 503, poi analizzato → il problema non è "nuovo"
    const back = compareReports(b, a);
    assert.strictEqual(back.rules.find((x) => x.id === 'pdf-image-only').status, 'not_verified');
  });
  await check('PDF troppo grande: download interrotto al limite, non dopo', async () => {
    const d = r.documents.find((x) => /enorme/.test(x.url));
    assert.strictEqual(d.status, 'error');
    assert.strictEqual(d.error, 'too_big');
    await new Promise((res) => setTimeout(res, 300));
    assert.ok(big.closed, 'connessione non chiusa');
    assert.ok(big.sent < 12 * 1048576, `inviati ${Math.round(big.sent / 1048576)} MB su 50`);
  });
  await check('report salvato: documenti e regole 2.2 conservati', () => {
    const s = sanitizeReport(JSON.parse(JSON.stringify(r)));
    assert.strictEqual(s.documents.length, 6);
    assert.ok(s.profile && s.profile.documents && s.profile.rules.includes('pdf-untagged') && s.profile.rules.includes('color-contrast'));
    assert.ok(s.violations.some((v) => v.id === 'wcag22-focus-obscured' && v.criteria[0] === '2.4.11'));
  });
  await check('WCAG 2.1: niente criteri 2.2', async () => {
    const r21 = await scan(url, { version: '2.1' });
    assert.strictEqual(r21.standard, 'WCAG 2.1 A/AA');
    const all = [...r21.violations, ...r21.incomplete];
    assert.ok(!all.some((x) => x.criteria.some((c) => ['2.4.11', '2.5.7', '2.5.8', '3.2.6', '3.3.7', '3.3.8'].includes(c))));
  });
  require('../public/wcag-data.js');
  const { CRITERIA } = globalThis.WCAG_DATA;
  const levelsIn = (rep) => new Set([...rep.violations, ...rep.incomplete].flatMap((x) => x.criteria.map((c) => CRITERIA[c].level)));
  await check('livelli A + AA + AAA: controlli AAA (bersagli 44 px) ed etichetta dello standard', async () => {
    const all = await scan(url, { version: '2.2', levels: ['A', 'AA', 'AAA'], wcag22Checks: true });
    assert.strictEqual(all.standard, 'WCAG 2.2 A/AA/AAA');
    assert.deepStrictEqual(all.levels, ['A', 'AA', 'AAA']);
    const t44 = all.violations.find((x) => x.id === 'aaa-target-size');
    assert.ok(t44 && t44.criteria[0] === '2.5.5' && t44.nodes.length >= 2);
    // <select> nativo senza stili: eccezione "controllo del browser" possibile → da verificare, non violazione
    assert.ok(!t44.nodes.some((n) => /<select/.test(n.html)), 'select nativo segnato come violazione');
    const t44i = all.incomplete.find((x) => x.id === 'aaa-target-size');
    assert.ok(t44i && t44i.nodes.some((n) => /<select/.test(n.html) && n.detail.exception === 'native'));
    assert.ok(all.profile.rules.includes('aaa-target-size') && all.profile.rules.includes('color-contrast-enhanced'));
    assert.ok(all.violations.some((x) => x.id === 'target-size'), 'restano i controlli AA');
  });
  await check('confronto: AAA spento nella seconda scansione = "non verificata", non "risolta"', async () => {
    const { compareReports } = require('../lib/compare');
    const opts = { version: '2.2', wcag22Checks: true };
    const withAaa = sanitizeReport(JSON.parse(JSON.stringify(await scan(url, { ...opts, levels: ['A', 'AA', 'AAA'] }))));
    const noAaa = sanitizeReport(JSON.parse(JSON.stringify(await scan(url, { ...opts, levels: ['A', 'AA'] }))));
    const c = compareReports(withAaa, noAaa);
    const st = (id) => (c.rules.find((x) => x.id === id) || {}).status;
    assert.strictEqual(st('aaa-target-size'), 'not_verified');
    assert.ok(!c.rules.some((x) => x.status === 'fixed'), 'nessuna regola deve risultare risolta: ' + c.rules.filter((x) => x.status === 'fixed').map((x) => x.id));
    assert.strictEqual(c.totals.fixedElements, 0);
    assert.strictEqual(c.scope.same, false);
    assert.ok(c.totals.notVerified >= 1);
    // stessa pagina, stesso profilo: tutto invariato
    const same = compareReports(noAaa, noAaa);
    assert.ok(same.scope.same && same.rules.every((x) => x.status === 'unchanged'));
    // report salvati prima della 0.5.2 (senza profilo): ricostruito da versione e livelli
    const legacy = (x) => { const y = JSON.parse(JSON.stringify(x)); delete y.profile; return y; };
    const l = compareReports(legacy(withAaa), legacy(noAaa));
    assert.strictEqual(l.rules.find((x) => x.id === 'aaa-target-size').status, 'not_verified');
    // una regola eseguita in entrambe e sparita nella seconda è davvero risolta
    const fixedAfter = JSON.parse(JSON.stringify(noAaa));
    fixedAfter.violations = fixedAfter.violations.filter((x) => x.id !== 'target-size');
    assert.strictEqual(compareReports(noAaa, fixedAfter).rules.find((x) => x.id === 'target-size').status, 'fixed');
  });
  await check('confronto: occorrenza passata a "da verificare", pagina PDF illeggibile, link riordinati, URL lunghi', () => {
    const { compareReports } = require('../lib/compare');
    const mk = (violations, incomplete = [], documents = []) => sanitizeReport({ finalUrl: 'https://esempio.it/', standard: 'WCAG 2.2 A/AA/AAA', violations, incomplete, documents,
      scannedAt: new Date().toISOString(), profile: { version: '2.2', levels: ['A', 'AA', 'AAA'], documents: true, rules: ['aaa-target-size', 'pdf-image-only', 'pdf-untagged'] } });
    const rule = (id, kind, nodes) => ({ id, kind, impact: 'minor', criteria: [id === 'aaa-target-size' ? '2.5.5' : '1.1.1'], text: { en: { title: id } }, nodes });
    const sel = { selector: '#sel', html: '<select id="sel">', detail: { width: '60', height: '20' } };
    // 1. <select> da violazione a "da verificare": non risolto
    const c1 = compareReports(mk([rule('aaa-target-size', 'violation', [sel])]), mk([], [rule('aaa-target-size', 'incomplete', [{ ...sel, detail: { ...sel.detail, exception: 'native' } }])]));
    const r1 = c1.rules.find((x) => x.id === 'aaa-target-size');
    assert.deepStrictEqual([r1.status, r1.fixed.length, r1.unverified[0].reason, r1.unverified[0].side], ['not_verified', 0, 'incomplete', 'after']);
    assert.strictEqual(c1.totals.fixedElements, 0);
    // 2. pagina illeggibile nella seconda scansione: il ticket "solo immagini" resta aperto
    const A = 'https://esempio.it/doc/a.pdf';
    const B = 'https://esempio.it/doc/b.pdf';
    const link = (sel2, url) => ({ selector: sel2, html: `<a href="${url}">`, detail: { url, file: url.split('/').pop() } });
    const okDoc = (url, extra = {}) => ({ url, type: 'pdf', status: 'ok', links: 1, pages: 1, pagesChecked: 1, textComplete: true, ...extra });
    const c2 = compareReports(mk([rule('pdf-image-only', 'violation', [link('li:nth-child(1) > a', A)])], [], [okDoc(A)]),
      mk([], [], [okDoc(A, { unreadablePages: 1, textComplete: false })]));
    const r2 = c2.rules.find((x) => x.id === 'pdf-image-only');
    assert.deepStrictEqual([r2.status, r2.unverified[0].reason], ['not_verified', 'unreadable']);
    // 3. link riordinati: A irraggiungibile (503), B ha acquisito il difetto
    const before = mk([rule('pdf-image-only', 'violation', [link('li:nth-child(1) > a', A)])], [], [okDoc(A), okDoc(B)]);
    const after = mk([rule('pdf-image-only', 'violation', [link('li:nth-child(1) > a', B)])], [], [{ url: A, type: 'pdf', status: 'error', error: 'download', httpStatus: 503, links: 1 }, okDoc(B)]);
    const r3 = compareReports(before, after).rules.find((x) => x.id === 'pdf-image-only');
    assert.notStrictEqual(r3.status, 'unchanged');
    assert.strictEqual(r3.added.length, 1, 'B deve risultare nuovo');
    assert.deepStrictEqual([r3.unverified.length, r3.unverified[0].httpStatus], [1, 503]);
    // 4. URL lunghi conservati per intero
    const L = 'https://esempio.it/archivio/' + 'cartella-molto-lunga/'.repeat(20) + 'documento.pdf';
    assert.ok(L.length > 400);
    const c4 = compareReports(mk([rule('pdf-image-only', 'violation', [link('#l', L)])], [], [okDoc(L)]), mk([], [], [okDoc(L)]));
    const r4 = c4.rules.find((x) => x.id === 'pdf-image-only');
    assert.deepStrictEqual([r4.status, r4.fixed.length, r4.unverified.length], ['fixed', 1, 0]);
    assert.strictEqual(mk([rule('pdf-image-only', 'violation', [link('#l', L)])]).violations[0].nodes[0].detail.url, L);
  });
  await check('confronto: PDF cifrato nella seconda scansione = lingua "non verificata", non risolta', async () => {
    const { compareReports } = require('../lib/compare');
    net.encrypt = true;
    const r3 = await scan(url, { version: '2.2', documents: true, wcag22Checks: true });
    net.encrypt = false;
    const d = r3.documents.find((x) => /relazione/.test(x.url));
    assert.deepStrictEqual([d.encrypted, d.unchecked], [true, ['lang', 'title']]);
    const c = compareReports(sanitizeReport(JSON.parse(JSON.stringify(r))), sanitizeReport(JSON.parse(JSON.stringify(r3))));
    const lang = c.rules.find((x) => x.id === 'pdf-no-lang');
    const u = lang.unverified.find((x) => /relazione/.test(x.url));
    assert.ok(u, 'relazione non tra i non verificati');
    assert.deepStrictEqual([u.reason, u.check, u.side], ['encrypted', 'lang', 'after']);
    assert.ok(!lang.fixed.some((n) => /relazione/.test(n.html)), 'lingua dichiarata risolta');
    assert.ok(!c.rules.find((x) => x.id === 'pdf-no-title').fixed.some((n) => /relazione/.test(n.html)), 'titolo dichiarato risolto');
  });
  await check('confronto: link spostati con gli stessi PDF = nessuna correzione o regressione fittizia', () => {
    const { compareReports } = require('../lib/compare');
    const A = 'https://esempio.it/doc/a.pdf';
    const B = 'https://esempio.it/doc/b.pdf';
    const mk = (nodes) => sanitizeReport({ finalUrl: 'https://esempio.it/', standard: 'WCAG 2.2 A/AA', scannedAt: new Date().toISOString(), incomplete: [],
      profile: { version: '2.2', levels: ['A', 'AA'], documents: true, rules: ['pdf-image-only'] },
      documents: [A, B].map((u) => ({ url: u, type: 'pdf', status: 'ok', links: 1, pages: 1, pagesChecked: 1, textComplete: true })),
      violations: [{ id: 'pdf-image-only', impact: 'critical', criteria: ['1.1.1'], text: { en: { title: 'x' } }, nodes }] });
    const link = (pos, u) => ({ selector: `li:nth-child(${pos}) > a`, html: `<a href="${u}">`, detail: { url: u } });
    const c = compareReports(mk([link(1, A), link(2, B)]), mk([link(1, B), link(2, A)]));
    const r1 = c.rules[0];
    assert.deepStrictEqual([r1.status, r1.fixed.length, r1.added.length, r1.remaining.length], ['unchanged', 0, 0, 2]);
    // due link allo stesso PDF, uno rimosso: un'occorrenza in meno, nessuna nuova
    const c2 = compareReports(mk([link(1, A), link(3, A)]), mk([link(3, A)]));
    assert.deepStrictEqual([c2.rules[0].fixed.length, c2.rules[0].added.length, c2.rules[0].fixed[0].selector], [1, 0, 'li:nth-child(1) > a']);
  });
  await check('confronto: il riepilogo non mostra miglioramenti se un\'occorrenza è solo passata a "da verificare"', () => {
    const { compareReports } = require('../lib/compare');
    const base = { finalUrl: 'https://esempio.it/', standard: 'WCAG 2.2 A/AA/AAA', scannedAt: new Date().toISOString(),
      profile: { version: '2.2', levels: ['A', 'AA', 'AAA'], rules: ['aaa-target-size'] } };
    const n = (sel) => ({ selector: sel, html: `<button id="${sel.slice(1)}">` });
    const rule = (kind, nodes) => ({ id: 'aaa-target-size', kind, impact: 'minor', criteria: ['2.5.5'], text: { en: { title: 'x' } }, nodes });
    const before = sanitizeReport({ ...base, violations: [rule('violation', [n('#a'), n('#b')])], incomplete: [] });
    const after = sanitizeReport({ ...base, violations: [rule('violation', [n('#a')])], incomplete: [rule('incomplete', [n('#b')])] });
    const T = compareReports(before, after).totals;
    assert.deepStrictEqual([T.before.elements, T.after.elements, T.fixedElements, T.unverifiedElements], [1, 1, 0, 1]);
  });
  await check('solo livello A: nessun criterio AA o AAA', async () => {
    const a = await scan(url, { version: '2.2', levels: ['A'], wcag22Checks: true, documents: true });
    assert.strictEqual(a.standard, 'WCAG 2.2 A');
    assert.deepStrictEqual([...levelsIn(a)], ['A']);
    assert.ok(a.violations.some((x) => x.id === 'pdf-untagged'), 'i PDF restano (1.3.1 è di livello A)');
  });
  await check('solo livello AAA: solo criteri AAA', async () => {
    const z = await scan(url, { version: '2.2', levels: ['AAA'], wcag22Checks: true, documents: true });
    assert.deepStrictEqual([...levelsIn(z)], ['AAA']);
    assert.ok(z.violations.some((x) => x.id === 'aaa-target-size'));
  });
  await closeBrowsers();
  srv.close();
  console.log(failures ? `\n${failures} test WCAG 2.2 / documenti NON superati.` : '\nTutti i test WCAG 2.2 e documenti superati.');
  process.exit(failures ? 1 : 0);
})();
