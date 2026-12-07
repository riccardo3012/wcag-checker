'use strict';

// Scansione di una pagina singola e scansione multi-ambiente (browser × dispositivo × preferenze).
const { newContext, gotoSafe, pageKey, engineAvailability, userError, assertPublicUrl, downloadProxy } = require('./browser');
const { analyzePage, customRule, filterLevels, criteriaInScope } = require('./analyze');
const { checkDocuments, RULES: DOC_RULES } = require('./documents');
const { TRACE_INIT_SOURCE, traceSources } = require('./source-trace');

/**
 * opts: { includeBestPractices, env, version ('2.2' | '2.1'), levels (['A','AA','AAA']),
 *         sourceTrace (risale al codice sorgente: vedi source-trace.js),
 *         documents (analizza i PDF e i documenti collegati: vedi documents.js),
 *         wcag22Checks (controlli WCAG 2.2 che spostano il focus: solo scansione singola) }
 */
async function scan(rawUrl, { includeBestPractices = false, env = {}, sourceTrace = false, version = '2.2', levels = ['A', 'AA'], documents = false, wcag22Checks = false } = {}) {
  const context = await newContext(env);
  const started = Date.now();
  try {
    if (sourceTrace) await context.addInitScript(TRACE_INIT_SOURCE);
    const page = await context.newPage();
    // Script caricati dalla pagina (per leggere le source map senza scaricarli di nuovo)
    const scripts = new Map();
    if (sourceTrace) page.on('response', (r) => { if (scripts.size < 300 && r.request().resourceType() === 'script') scripts.set(r.url(), r); });
    const { url, response } = await gotoSafe(page, rawUrl);
    await page.evaluate(() => window.__a11y && window.__a11y.arm()).catch(() => {});
    const res = await analyzePage(page, { includeBestPractices, version, levels, wcag22Checks });
    if (documents) {
      const d = await checkDocuments(page, context, { assertUrl: assertPublicUrl, makeRule: customRule, proxy: await downloadProxy() })
        .catch((err) => { console.error('[documents]', err.message); return { documents: [], rules: [], failed: true }; });
      res.documents = d.documents;
      if (!d.failed) {
        res.profile.documents = true;
        const docRules = Object.keys(DOC_RULES).filter((id) => criteriaInScope(DOC_RULES[id].criteria, res.profile.version, res.levels));
        res.profile.rules = [...new Set([...res.profile.rules, ...docRules])].sort();
      }
      for (const r of filterLevels(d.rules, res.levels)) (r.kind === 'violation' ? res.violations : res.incomplete).push(r);
      const ORDER = { critical: 0, serious: 1, moderate: 2, minor: 3 };
      const sort = (a, b) => ORDER[a.impact] - ORDER[b.impact] || b.nodes.length - a.nodes.length;
      res.violations.sort(sort);
      res.incomplete.sort(sort);
    }
    if (sourceTrace) {
      const html = response ? await response.text().catch(() => null) : null;
      res.sourceTrace = await traceSources(page, [...res.violations, ...res.incomplete], { html, pageUrl: res.finalUrl, scripts })
        .catch((err) => { console.error('[source-trace]', err.message); return { traced: 0, error: true }; });
    }
    return {
      ...res,
      requestedUrl: url.href,
      pageKey: pageKey(res.finalUrl),
      httpStatus: response ? response.status() : null,
      env: { engine: 'chromium', device: 'desktop', ...env },
      scannedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
    };
  } finally {
    await context.close().catch(() => {});
  }
}

// Configurazioni predefinite dei test di preferenza/visualizzazione.
const VARIANTS = {
  default: {},
  zoom200: { zoom: 2 },
  zoom400: { zoom: 4 },
  landscape: { orientation: 'landscape' },
  portrait: { orientation: 'portrait' },
  dark: { colorScheme: 'dark' },
  forcedColors: { forcedColors: 'active' },
  reducedMotion: { reducedMotion: 'reduce' },
};

/**
 * Esegue la stessa pagina su più ambienti.
 * combos: [{ engine, device, variant }]
 */
async function scanMatrix(rawUrl, combos, { onProgress } = {}) {
  if (!Array.isArray(combos) || !combos.length) throw userError('matrix_empty');
  if (combos.length > 40) throw userError('matrix_too_big');
  const avail = await engineAvailability();
  const results = [];
  for (const [i, c] of combos.entries()) {
    const env = { engine: c.engine, device: c.device, ...(VARIANTS[c.variant] || {}) };
    const row = { ...c, env };
    if (!avail[c.engine]) {
      row.status = 'unavailable';
    } else {
      try {
        const r = await scan(rawUrl, { env });
        row.status = 'ok';
        row.summary = summarize(r);
        row.report = { ...r, violations: r.violations.map(stripShots), incomplete: r.incomplete.map(stripShots) };
      } catch (err) {
        row.status = 'error';
        row.error = err.code || 'internal';
        row.detail = err.detail || err.message.split('\n')[0];
      }
    }
    results.push(row);
    if (onProgress) onProgress(i + 1, combos.length);
  }
  return { url: rawUrl, scannedAt: new Date().toISOString(), availability: avail, results };
}

const stripShots = (r) => ({ ...r, nodes: r.nodes.map(({ screenshot, ...n }) => n) });

function summarize(r) {
  const perImpact = { critical: 0, serious: 0, moderate: 0, minor: 0 };
  let elements = 0;
  for (const v of r.violations) { perImpact[v.impact] += v.nodes.length; elements += v.nodes.length; }
  return { rules: r.violations.length, elements, perImpact, incomplete: r.incomplete.length, ruleIds: r.violations.map((v) => v.id) };
}

module.exports = { scan, scanMatrix, summarize, VARIANTS };
