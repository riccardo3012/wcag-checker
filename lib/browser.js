'use strict';

// Gestione browser (Chromium, Firefox, WebKit), profili di dispositivo e protezione SSRF.
const dns = require('dns').promises;
const net = require('net');
const playwright = require('playwright');
const { PAGE_UTILS_SOURCE } = require('./page-utils');

const ALLOW_PRIVATE = process.env.ALLOW_PRIVATE_HOSTS === '1';
const NAV_TIMEOUT = Number(process.env.SCAN_TIMEOUT_MS || 45000);
// Proxy in uscita opzionale (es. ambienti aziendali): SCAN_PROXY oppure HTTPS_PROXY.
const PROXY = process.env.SCAN_PROXY || process.env.HTTPS_PROXY || process.env.https_proxy || '';
const ENGINES = ['chromium', 'firefox', 'webkit'];

const browsers = {};
function getBrowser(engine = 'chromium') {
  if (!ENGINES.includes(engine)) throw userError('bad_engine', engine);
  if (!browsers[engine]) {
    const opts = {};
    if (engine === 'chromium') {
      opts.args = ['--no-sandbox'];
      if (process.env.CHROMIUM_PATH) opts.executablePath = process.env.CHROMIUM_PATH;
    }
    if (PROXY) opts.proxy = { server: PROXY, bypass: process.env.SCAN_PROXY_BYPASS || 'localhost,127.0.0.1' };
    browsers[engine] = playwright[engine].launch(opts).catch((err) => {
      delete browsers[engine];
      const e = userError('engine_unavailable', engine);
      e.cause = err;
      throw e;
    });
  }
  return browsers[engine];
}

// Quali motori sono installati (verifica una sola volta).
let availability = null;
async function engineAvailability() {
  if (!availability) {
    availability = {};
    for (const e of ENGINES) {
      try { await getBrowser(e); availability[e] = true; } catch { availability[e] = false; }
    }
  }
  return availability;
}

// Profili di dispositivo. Firefox non supporta isMobile: si emula con viewport e user agent.
const DEVICES = {
  desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' },
  tablet: { viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' },
};
// Desktop: user agent reale del browser installato, senza modifiche (sistema operativo e versione veri).
// Si può sostituire con SCAN_USER_AGENT.
const realUa = new Map();
async function desktopUserAgent(engine, browser) {
  if (process.env.SCAN_USER_AGENT) return process.env.SCAN_USER_AGENT;
  if (!realUa.has(engine)) {
    let ua;
    try {
      const ctx = await browser.newContext();
      ua = await (await ctx.newPage()).evaluate(() => navigator.userAgent);
      await ctx.close();
    } catch { ua = undefined; }
    realUa.set(engine, ua || undefined);
  }
  return realUa.get(engine);
}

/**
 * Crea un contesto browser per un ambiente.
 * env: { engine, device, orientation: 'portrait'|'landscape', zoom: 1|2|4, colorScheme, forcedColors, reducedMotion }
 */
async function newContext(env = {}) {
  const engine = env.engine || 'chromium';
  const browser = await getBrowser(engine);
  const dev = DEVICES[env.device || 'desktop'] || DEVICES.desktop;
  let { width, height } = dev.viewport;
  const portrait = height >= width;
  if ((env.orientation === 'landscape' && portrait) || (env.orientation === 'portrait' && !portrait)) [width, height] = [height, width];
  // Lo zoom del browser equivale a ridurre la viewport in pixel CSS (WCAG 1.4.10: 1280px al 400% = 320px).
  const zoom = Number(env.zoom) || 1;
  const opts = {
    viewport: { width: Math.round(width / zoom), height: Math.round(height / zoom) },
    deviceScaleFactor: (dev.deviceScaleFactor || 1) * zoom,
    locale: 'it-IT',
    userAgent: dev.userAgent || await desktopUserAgent(engine, browser),
    ignoreHTTPSErrors: true,
    bypassCSP: true,
    colorScheme: env.colorScheme || 'light',
    reducedMotion: env.reducedMotion || 'no-preference',
    forcedColors: env.forcedColors || 'none',
  };
  if (engine !== 'firefox') { opts.isMobile = !!dev.isMobile; opts.hasTouch = !!dev.hasTouch; }
  const context = await browser.newContext(opts);
  context.setDefaultNavigationTimeout(NAV_TIMEOUT);
  context.setDefaultTimeout(15000);
  await context.addInitScript(PAGE_UTILS_SOURCE);
  if (!ALLOW_PRIVATE) {
    // Blocca sotto-richieste e redirect verso host locali/privati (con IP letterale).
    await context.route('**/*', (route) => {
      try {
        const h = new URL(route.request().url()).hostname.replace(/^\[|\]$/g, '');
        if (h === 'localhost' || (net.isIP(h) && isPrivateIp(h))) return route.abort();
      } catch { /* data:, blob: ecc. */ }
      return route.continue();
    });
  }
  return context;
}

// Se il sito risponde con un errore o con una pagina di verifica anti-bot, il report
// descriverebbe quella pagina e non il sito: meglio fermarsi e dirlo.
const CHALLENGE_TITLE = /^(just a moment|ci siamo quasi|un momento|attention required|access denied|accesso negato|checking your browser|verifica.*(sicurezza|browser)|security check|ddos-guard|pardon our interruption)/i;
async function assertRealPage(page, response) {
  const status = response ? response.status() : 0;
  const info = await page.evaluate(() => ({
    title: document.title || '',
    challenge: !!document.querySelector('#challenge-form, #challenge-stage, #cf-challenge-running, .cf-turnstile, script[src*="challenges.cloudflare.com"], #px-captcha, iframe[src*="captcha"], .g-recaptcha, #sec-if-cpt-container'),
  })).catch(() => ({ title: '', challenge: false }));
  const challenge = info.challenge || CHALLENGE_TITLE.test(info.title.trim());
  if (challenge) throw userError('bot_blocked', `HTTP ${status || '?'} – "${info.title.slice(0, 80)}"`);
  if (status >= 400) throw userError('http_error', `HTTP ${status}${info.title ? ` – "${info.title.slice(0, 80)}"` : ''}`);
}

async function gotoSafe(page, rawUrl) {
  const url = await assertPublicUrl(normalizeInputUrl(rawUrl));
  let response;
  try {
    response = await page.goto(url.href, { waitUntil: 'load' });
  } catch (err) {
    throw userError('load_fail', err.message.split('\n')[0]);
  }
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  if (!ALLOW_PRIVATE && page.url() !== url.href) await assertPublicUrl(page.url());
  await assertRealPage(page, response);
  return { url, response };
}

function normalizeInputUrl(raw) {
  raw = String(raw || '').trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = 'https://' + raw;
  return raw;
}

// Chiave per riconoscere "la stessa pagina" (per i confronti): senza hash, slash finale e www.
function pageKey(u) {
  try {
    const x = new URL(u);
    x.hash = '';
    const host = x.hostname.replace(/^www\./, '');
    return `${host}${x.port ? ':' + x.port : ''}${x.pathname.replace(/\/+$/, '') || '/'}${x.search}`;
  } catch { return String(u); }
}

// --- Protezione SSRF: blocca indirizzi locali / privati -------------------
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l.startsWith('::ffff:')) return isPrivateIp(l.slice(7));
    return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80');
  }
  return false;
}

async function assertPublicUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw userError('invalid_url');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw userError('bad_protocol');
  }
  if (ALLOW_PRIVATE) return url;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw userError('private_host');
  }
  let addrs;
  try {
    addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  } catch {
    // Dietro un proxy la risoluzione DNS avviene sul proxy stesso.
    if (PROXY) return url;
    throw userError('dns_fail', host);
  }
  if (addrs.some((a) => isPrivateIp(a.address))) {
    throw userError('private_host');
  }
  return url;
}

// Errori mostrabili all'utente: il client traduce il codice nella lingua scelta.
function userError(code, detail = '') {
  const e = new Error(code + (detail ? ': ' + detail : ''));
  e.userFacing = true;
  e.code = code;
  e.detail = detail;
  return e;
}

async function closeBrowsers() {
  for (const k of Object.keys(browsers)) {
    const b = await browsers[k].catch(() => null);
    delete browsers[k];
    if (b) await b.close().catch(() => {});
  }
}

module.exports = {
  ENGINES, DEVICES, getBrowser, engineAvailability, newContext, gotoSafe, assertPublicUrl,
  normalizeInputUrl, pageKey, isPrivateIp, userError, closeBrowsers, ALLOW_PRIVATE,
};
