'use strict';
// Test dei controlli WCAG 2.2 e dei documenti collegati (PDF).
process.env.ALLOW_PRIVATE_HOSTS = '1';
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
  return { plain: Buffer.from(await plain.save()), tagged: Buffer.from(await tagged.save()), scanned: Buffer.from(await scanned.save()) };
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
</main>
</body></html>`;

(async () => {
  const pdfs = await makePdfs();
  const srv = http.createServer((q, r) => {
    const files = { '/doc/relazione.pdf': pdfs.plain, '/doc/bilancio.pdf': pdfs.tagged, '/doc/modulo.pdf': pdfs.scanned };
    if (files[q.url]) { r.setHeader('content-type', 'application/pdf'); return r.end(files[q.url]); }
    if (q.url === '/doc/regolamento.docx') { r.setHeader('content-type', 'application/octet-stream'); return r.end('PK'); }
    r.setHeader('content-type', 'text/html');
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
    const on = (id) => (rule(id) ? rule(id).nodes.map((n) => (/href="([^"]+)"/.exec(n.html) || [])[1]) : []);
    assert.deepStrictEqual(on('pdf-untagged').sort(), ['/doc/modulo.pdf', '/doc/relazione.pdf']);
    assert.deepStrictEqual(on('pdf-no-lang').sort(), ['/doc/modulo.pdf', '/doc/relazione.pdf']);
    assert.deepStrictEqual(on('pdf-no-title'), ['/doc/relazione.pdf']);
    assert.deepStrictEqual(on('pdf-image-only'), ['/doc/modulo.pdf']);
    assert.deepStrictEqual(on('pdf-title-hidden'), ['/doc/modulo.pdf']);
    assert.deepStrictEqual(on('doc-manual-check'), ['/doc/regolamento.docx']);
    assert.strictEqual(r.documents.length, 4);
    assert.ok(r.documents.find((d) => /bilancio/.test(d.url)).tagged);
  });
  await check('report salvato: documenti e regole 2.2 conservati', () => {
    const s = sanitizeReport(JSON.parse(JSON.stringify(r)));
    assert.strictEqual(s.documents.length, 4);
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
    assert.ok(all.violations.some((x) => x.id === 'target-size'), 'restano i controlli AA');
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
