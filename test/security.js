'use strict';
// Test di sicurezza e dei casi segnalati nella review 0.4.1 (eseguibile con: npm run test:security)
process.env.ALLOW_PRIVATE_HOSTS = '0';
const http = require('http');
const net = require('net');
const assert = require('assert');
const { startGuard, isPrivateIp } = require('../lib/net-guard');
const { getBrowser, closeBrowsers, assertRealPage, assertPublicUrl } = require('../lib/browser');
const { sanitizeReport } = require('../lib/report-schema');

let failures = 0;
async function check(name, fn) {
  try { await fn(); console.log('✓', name); } catch (e) { failures++; console.log('✗', name, '–', e.message); }
}

// Richiesta CONNECT al proxy di controllo: restituisce lo stato HTTP della risposta.
function connectVia(guardUrl, target) {
  const g = new URL(guardUrl);
  return new Promise((resolve) => {
    const s = net.connect(Number(g.port), g.hostname, () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    s.once('data', (d) => { resolve(Number(/^HTTP\/1\.\d (\d{3})/.exec(String(d))?.[1] || 0)); s.destroy(); });
    s.once('error', () => resolve(0));
    setTimeout(() => { resolve(-1); s.destroy(); }, 5000);
  });
}

(async () => {
  // Servizio "interno" che non deve mai essere raggiunto
  let internalHits = 0;
  const internal = http.createServer((_q, r) => { internalHits++; r.end('secret'); });
  await new Promise((r) => internal.listen(0, '127.0.0.1', r));
  const ip = internal.address().port;

  // --- 1. SSRF ---------------------------------------------------------------
  await check('indirizzi privati riconosciuti (IPv4, IPv6, IPv4 in IPv6)', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1']) {
      assert.ok(isPrivateIp(a), a);
    }
    for (const a of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.ok(!isPrivateIp(a), a);
  });

  const guard = await startGuard({});
  await check('il proxy di controllo blocca localhost, IP privati e forme alternative', async () => {
    for (const t of [`127.0.0.1:${ip}`, `localhost:${ip}`, `localhost.:${ip}`, `[::1]:${ip}`, `2130706433:${ip}`, `0x7f000001:${ip}`, `127.1:${ip}`, `169.254.169.254:80`, `foo.internal:443`]) {
      const st = await connectVia(guard.url, t);
      assert.notStrictEqual(st, 200, `${t} → ${st}`);
    }
    assert.strictEqual(internalHits, 0, 'il servizio interno è stato raggiunto');
  });
  await guard.close();

  await check('assertPublicUrl rifiuta nomi locali', async () => {
    for (const u of ['http://localhost/', 'http://printer.local/', 'http://db.internal/', 'http://127.0.0.1/', 'http://[::1]/']) {
      await assert.rejects(assertPublicUrl(u), (e) => e.code === 'private_host', u);
    }
  });

  await check('il browser non raggiunge risorse interne (immagini, fetch, iframe, WebSocket)', async () => {
    const browser = await getBrowser('chromium');
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.setContent(`<img src="http://127.0.0.1:${ip}/img"><img src="http://localhost:${ip}/img2"><iframe src="http://127.0.0.1:${ip}/frame"></iframe>`);
    await page.evaluate(async (p) => {
      await fetch(`http://127.0.0.1:${p}/fetch`).catch(() => {});
      await fetch(`http://localhost:${p}/fetch2`).catch(() => {});
      await new Promise((r) => { try { const w = new WebSocket(`ws://127.0.0.1:${p}/ws`); w.onerror = w.onclose = r; setTimeout(r, 1500); } catch { r(); } });
    }, ip).catch(() => {});
    await page.waitForTimeout(500);
    await ctx.close();
    assert.strictEqual(internalHits, 0, `richieste arrivate al servizio interno: ${internalHits}`);
  });

  // --- 2. Report salvati: niente HTML iniettabile -------------------------------
  await check('i report salvati vengono ripuliti (screenshot, gravità, URL, campi extra)', () => {
    const evil = '"><img src=x onerror=alert(1)>';
    const r = sanitizeReport({
      finalUrl: 'https://example.org/', title: 'T', pageScreenshot: evil, extra: '<script>',
      violations: [{ id: 'image-alt', impact: 'critical" onmouseover="x', criteria: ['1.1.1', '<b>'], helpUrl: 'javascript:alert(1)', kind: 'violation',
        text: { en: { title: 'a', description: 'b' } },
        nodes: [{ selector: 'img', target: ['img'], html: '<img>', screenshot: evil, impact: 'x', contrast: { fg: 'red;background:url(x)', bg: '#fff' }, inspect: { attrs: { 'on<x>': 'y', alt: 'ok' } } }] }],
    });
    const v = r.violations[0], n = v.nodes[0];
    assert.strictEqual(r.pageScreenshot, undefined);
    assert.strictEqual(r.extra, undefined);
    assert.strictEqual(v.impact, 'minor');
    assert.deepStrictEqual(v.criteria, ['1.1.1']);
    assert.strictEqual(v.helpUrl, '');
    assert.strictEqual(n.screenshot, undefined);
    assert.strictEqual(n.impact, 'minor');
    assert.strictEqual(n.contrast, undefined);
    assert.deepStrictEqual(Object.keys(n.inspect.attrs), ['alt']);
    assert.throws(() => sanitizeReport({ finalUrl: 'javascript:alert(1)', violations: [] }));
  });

  // --- 4. Pagine di verifica anti-bot vs CAPTCHA nel contenuto --------------------
  const browser = await getBrowser('chromium');
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const resp = (status, headers = {}) => ({ status: () => status, allHeaders: async () => headers });
  const body = '<p>' + 'Testo della pagina contatti. '.repeat(40) + '</p>' + Array.from({ length: 8 }, (_, i) => `<a href="/p${i}">Link ${i}</a>`).join('');
  await check('un modulo con reCAPTCHA (200 OK) NON è un blocco anti-bot', async () => {
    await page.setContent(`<title>Contatti</title>${body}<form><div class="g-recaptcha"></div></form>`);
    await assertRealPage(page, resp(200));
  });
  await check('la schermata Cloudflare è riconosciuta come blocco', async () => {
    await page.setContent('<title>Just a moment...</title><div id="challenge-stage"></div>');
    await assert.rejects(assertRealPage(page, resp(403)), (e) => e.code === 'bot_blocked');
  });
  await check('pagina quasi vuota con solo CAPTCHA e 403 = blocco', async () => {
    await page.setContent('<title>Verifica</title><div class="h-captcha"></div>');
    await assert.rejects(assertRealPage(page, resp(403)), (e) => e.code === 'bot_blocked');
  });
  await check('intestazione cf-mitigated: challenge = blocco', async () => {
    await page.setContent(`<title>Home</title>${body}`);
    await assert.rejects(assertRealPage(page, resp(403, { 'cf-mitigated': 'challenge' })), (e) => e.code === 'bot_blocked');
  });
  await check('404 segnalato come errore HTTP', async () => {
    await page.setContent('<title>Not found</title>');
    await assert.rejects(assertRealPage(page, resp(404)), (e) => e.code === 'http_error');
  });
  await ctx.close();

  await closeBrowsers();
  internal.close();
  console.log(failures ? `\n${failures} test non superati.` : '\nTutti i test di sicurezza superati.');
  process.exit(failures ? 1 : 0);
})();
