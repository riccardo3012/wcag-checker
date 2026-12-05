'use strict';
// Test rapido: scansiona test/fixture.html (pagina con errori noti) e verifica le regole attese.
process.env.ALLOW_PRIVATE_HOSTS = '1';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { scan } = require('../lib/scanner');
const { closeBrowsers } = require('../lib/browser');

const html = fs.readFileSync(path.join(__dirname, 'fixture.html'));
const srv = http.createServer((_q, r) => { r.setHeader('content-type', 'text/html'); r.end(html); });
srv.listen(0, '127.0.0.1', async () => {
  const url = `http://127.0.0.1:${srv.address().port}/`;
  const expected = ['image-alt', 'color-contrast', 'button-name', 'link-name', 'list', 'html-has-lang', 'document-title', 'aria-roles', 'aria-valid-attr', 'frame-title', 'meta-viewport'];
  let ok = true;
  try {
    const r = await scan(url);
    const found = new Set(r.violations.map((v) => v.id));
    for (const id of expected) {
      const hit = found.has(id);
      if (!hit) ok = false;
      console.log(hit ? '✓' : '✗', id);
    }
  } catch (e) { console.error(e); ok = false; }
  await closeBrowsers();
  srv.close();
  console.log(ok ? '\nTutti i controlli attesi sono stati rilevati.' : '\nAlcuni controlli attesi mancano.');
  process.exit(ok ? 0 : 1);
});
