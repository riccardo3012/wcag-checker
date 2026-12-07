'use strict';
// Test del collegamento problema → codice sorgente (HTML del server, source map, React, attributi di build).
process.env.ALLOW_PRIVATE_HOSTS = '1';
const http = require('http');
const assert = require('assert');
const { SourceMapGenerator } = require('source-map-js');
const { scan } = require('../lib/scanner');
const { closeBrowsers } = require('../lib/browser');
const { normalizePath, parseStack } = require('../lib/source-trace');

let failures = 0;
async function check(name, fn) {
  try { await fn(); console.log('✓', name); } catch (e) { failures++; console.log('✗', name, '–', e.message); }
}

// "Bundle" minificato: la riga 3 crea un'immagine senza alt; la source map la riporta a src/widgets/Banner.js:7
const ORIGINAL = [
  "import { logo } from '../assets';",
  '',
  'export function renderBanner(root) {',
  "  const box = document.createElement('div');",
  "  box.className = 'banner';",
  '  // immagine del banner',
  "  const img = document.createElement('img');",
  '  img.src = logo;',
  '  box.appendChild(img);',
  '  root.appendChild(box);',
  '}',
].join('\n');
const BUNDLE_LINES = [
  '/* bundle */',
  '(function(){',
  "function r(t){var b=document.createElement('div');b.className='banner';var i=document.createElement('img');i.src='data:image/gif;base64,R0lGODlhAQABAAAAACw=';b.appendChild(i);t.appendChild(b)}",
  "r(document.getElementById('app'));",
  "window.q=function q(e){return e&&e.price?'\u20ac '+e.price.toFixed(2):'n.d.'};",
  '})();',
  '//# sourceMappingURL=bundle.js.map',
];
const gen = new SourceMapGenerator({ file: 'bundle.js' });
const col = (needle) => BUNDLE_LINES[2].indexOf(needle);
gen.addMapping({ generated: { line: 3, column: 0 }, original: { line: 3, column: 0 }, source: 'webpack://demo/./src/widgets/Banner.js', name: 'renderBanner' });
gen.addMapping({ generated: { line: 3, column: col("var b=") }, original: { line: 4, column: 2 }, source: 'webpack://demo/./src/widgets/Banner.js' });
gen.addMapping({ generated: { line: 3, column: col("var i=") }, original: { line: 7, column: 2 }, source: 'webpack://demo/./src/widgets/Banner.js' });
gen.addMapping({ generated: { line: 3, column: col("i.src") }, original: { line: 8, column: 2 }, source: 'webpack://demo/./src/widgets/Banner.js' });
gen.setSourceContent('webpack://demo/./src/widgets/Banner.js', ORIGINAL);
// Componente "PriceTag" (React in produzione: nome minificato "q", ritrovato nel bundle tramite il testo della funzione)
gen.addMapping({ generated: { line: 5, column: 'window.q=function '.length }, original: { line: 2, column: 16 }, source: 'webpack://demo/./src/widgets/PriceTag.jsx', name: 'PriceTag' });
gen.setSourceContent('webpack://demo/./src/widgets/PriceTag.jsx', "import React from 'react';\nexport function PriceTag({ price }) {\n  return <span>{price}</span>;\n}");

const HTML = `<!doctype html>
<html lang="it">
<head><title>Source map</title></head>
<body>
<main>
  <h1>Prova</h1>
  <!-- <img src="commento.png"> -->
  <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" class="hero">
  <div id="app"></div>
  <p><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-insp-path="src/components/Card.vue:14:5:img" class="card"></p>
  <div id="react-root"></div>
</main>
<script src="bundle.js"></script>
<script>
  // Simula le informazioni di sviluppo di React 18 (_debugSource) su un elemento
  var el = document.createElement('img');
  el.setAttribute('src', 'data:image/gif;base64,R0lGODlhAQABAAAAACw=');
  el.className = 'avatar';
  function UserAvatar() {}
  function ProfileCard() {}
  el.__reactFiber$x1 = { _debugSource: { fileName: '/home/dev/app/src/components/UserAvatar.jsx', lineNumber: 21, columnNumber: 7 },
    _debugOwner: { type: UserAvatar, _debugOwner: { type: ProfileCard } } };
  document.getElementById('react-root').appendChild(el);
  // React in produzione: nessuna informazione di sviluppo, solo la funzione (minificata) del componente
  var b = document.createElement('button');
  b.className = 'price-btn';
  b.__reactFiber$x2 = { return: { type: function () {}, return: { type: window.q } } };
  b.__reactFiber$x2.return.type = window.q;
  document.getElementById('react-root').appendChild(b);
</script>
</body>
</html>`;

const srv = http.createServer((q, r) => {
  if (q.url === '/bundle.js') { r.setHeader('content-type', 'text/javascript'); return r.end(BUNDLE_LINES.join('\n')); }
  if (q.url === '/bundle.js.map') { r.setHeader('content-type', 'application/json'); return r.end(gen.toString()); }
  r.setHeader('content-type', 'text/html');
  return r.end(HTML);
});

srv.listen(0, '127.0.0.1', async () => {
  const url = `http://127.0.0.1:${srv.address().port}/pagina.html`;
  await check('percorsi normalizzati (webpack, assoluti, URL)', () => {
    assert.strictEqual(normalizePath('webpack://app/./src/App.jsx'), 'src/App.jsx');
    assert.strictEqual(normalizePath('/home/dev/app/src/components/A.tsx'), 'src/components/A.tsx');
    assert.strictEqual(normalizePath('C:\\progetti\\app\\src\\B.vue'), 'src/B.vue');
    assert.strictEqual(normalizePath('http://localhost:5173/src/C.tsx?t=123'), 'src/C.tsx');
    assert.strictEqual(parseStack('Error\n    at r (https://x.it/b.js:3:120)\n    at https://x.it/b.js:4:1').length, 2);
    assert.strictEqual(parseStack('r@https://x.it/b.js:3:120').length, 1);
  });
  let report;
  await check('scansione con tracciamento del sorgente', async () => {
    report = await scan(url, { sourceTrace: true });
    assert.ok(report.sourceTrace && report.sourceTrace.traced > 0, JSON.stringify(report.sourceTrace));
  });
  const imgs = report ? (report.violations.find((v) => v.id === 'image-alt') || { nodes: [] }).nodes : [];
  const bySel = (re) => imgs.find((n) => re.test(n.html));
  await check('HTML del server: riga esatta dell\'immagine (commenti ignorati)', () => {
    const n = bySel(/class="hero"/);
    assert.ok(n && n.source, 'nessuna sorgente');
    assert.strictEqual(n.source.via, 'html');
    assert.strictEqual(n.source.file, '/pagina.html');
    assert.strictEqual(n.source.line, 8);
    assert.strictEqual(n.source.confidence, 'high');
    assert.ok(n.source.snippet.lines.some((l) => l.includes('class="hero"')));
  });
  await check('elemento creato da JavaScript: source map → src/widgets/Banner.js:7', () => {
    const n = imgs.find((x) => !/class=/.test(x.html) && !/data-insp/.test(x.html));
    assert.ok(n && n.source, 'nessuna sorgente');
    assert.strictEqual(n.source.via, 'stack');
    assert.strictEqual(n.source.file, 'src/widgets/Banner.js');
    assert.strictEqual(n.source.line, 7);
    assert.ok(n.source.snippet && n.source.snippet.lines.some((l) => l.includes("createElement('img')")), 'estratto del codice originale');
  });
  await check('attributo di build (code-inspector): file, riga e colonna', () => {
    const n = bySel(/data-insp-path/);
    assert.ok(n && n.source);
    assert.deepStrictEqual([n.source.via, n.source.file, n.source.line, n.source.column], ['data-attr', 'src/components/Card.vue', 14, 5]);
  });
  await check('React (informazioni di sviluppo): file del componente e catena dei componenti', () => {
    const n = bySel(/class="avatar"/);
    assert.ok(n && n.source);
    assert.strictEqual(n.source.via, 'react');
    assert.strictEqual(n.source.file, 'src/components/UserAvatar.jsx');
    assert.strictEqual(n.source.line, 21);
    assert.deepStrictEqual(n.source.components, ['UserAvatar', 'ProfileCard']);
  });
  await check('React in produzione con source map: definizione del componente (nome originale)', () => {
    const btn = report && (report.violations.find((v) => v.id === 'button-name') || { nodes: [] }).nodes.find((n) => /price-btn/.test(n.html));
    assert.ok(btn && btn.source, 'nessuna sorgente');
    assert.deepStrictEqual([btn.source.via, btn.source.file, btn.source.line, btn.source.component, btn.source.detail], ['react', 'src/widgets/PriceTag.jsx', 2, 'PriceTag', 'component-definition']);
  });
  await check('senza opzione nessun tracciamento', async () => {
    const r = await scan(url);
    assert.ok(!r.sourceTrace);
    assert.ok(r.violations.every((v) => v.nodes.every((n) => !n.source)));
  });
  await closeBrowsers();
  srv.close();
  console.log(failures ? `\n${failures} test sul codice sorgente NON superati.` : '\nTutti i test sul codice sorgente superati.');
  process.exit(failures ? 1 : 0);
});
