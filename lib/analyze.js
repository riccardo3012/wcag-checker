'use strict';

// Analisi di una pagina già aperta: axe-core (EN + IT), dettagli degli elementi e controlli dinamici.
const fs = require('fs');
const { PAGE_UTILS_SOURCE } = require('./page-utils');
const wcag22 = require('./wcag22');
require('../public/wcag-data.js');
const { CRITERIA: WCAG_CRITERIA, cleanLevels } = globalThis.WCAG_DATA;
const documents = require('./documents');
const { criteriaInScope } = require('./scope');

const AXE_SOURCE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const AXE_LOCALE_IT = JSON.parse(fs.readFileSync(require.resolve('axe-core/locales/it.json'), 'utf8'));
const AXE_VERSION = require('axe-core/package.json').version;
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const WCAG22_TAGS = [...WCAG_TAGS, 'wcag22a', 'wcag22aa'];
const standardLabel = (version, levels = ['A', 'AA']) => `WCAG ${version === '2.1' ? '2.1' : '2.2'} ${cleanLevels(levels).join('/')}`;
// Tag di axe-core per versione e livelli scelti
function axeTags(version, levels) {
  const tags = [];
  for (const l of cleanLevels(levels)) {
    const x = l.toLowerCase();
    tags.push(`wcag2${x}`, `wcag21${x}`);
    if (version !== '2.1') tags.push(`wcag22${x}`);
  }
  return tags;
}
// Tiene solo i criteri dei livelli scelti; una regola senza più criteri viene tolta
function filterLevels(rules, levels) {
  const lv = cleanLevels(levels);
  return rules.filter((r) => {
    if (!r.criteria.length) return true; // buone pratiche
    r.criteria = r.criteria.filter((c) => !WCAG_CRITERIA[c] || lv.includes(WCAG_CRITERIA[c].level));
    return r.criteria.length > 0;
  });
}
const MAX_SCREENSHOTS = Number(process.env.MAX_SCREENSHOTS || 40);
const IMPACT_ORDER = { critical: 0, serious: 1, moderate: 2, minor: 3 };

// Regole aggiuntive per gli stati dinamici (non presenti in axe-core).
const CUSTOM_RULES = {
  'dyn-focus-not-in-dialog': {
    impact: 'serious', criteria: ['2.4.3'], helpUrl: 'https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/',
    it: { title: 'Il focus non è all\'interno della finestra modale aperta', description: 'Quando si apre una finestra modale il focus della tastiera deve spostarsi al suo interno e restarci finché non viene chiusa.' },
    en: { title: 'Focus is not inside the open modal dialog', description: 'When a modal dialog opens, keyboard focus must move into it and stay there until it is closed.' },
  },
  'dyn-message-not-announced': {
    impact: 'serious', criteria: ['4.1.3', '3.3.1'], helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html',
    it: { title: 'Messaggio dinamico non annunciato agli screen reader', description: 'Un messaggio (errore, conferma, stato) è comparso dopo un\'azione ma non si trova in una regione live (role="alert", role="status" o aria-live): chi usa uno screen reader non lo sente.' },
    en: { title: 'Dynamic message not announced to screen readers', description: 'A message (error, confirmation, status) appeared after an action but is not in a live region (role="alert", role="status" or aria-live): screen reader users do not hear it.' },
  },
  'dyn-reflow': {
    impact: 'serious', criteria: ['1.4.10'], helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/reflow.html',
    it: { title: 'Scorrimento orizzontale a larghezza ridotta (zoom 400% / mobile)', description: 'A 320px di larghezza CSS il contenuto deve ridisporsi senza scorrimento orizzontale.' },
    en: { title: 'Horizontal scrolling at narrow width (400% zoom / mobile)', description: 'At 320 CSS pixels wide, content must reflow without horizontal scrolling.' },
  },
  ...wcag22.RULES,
  ...documents.RULES,
};

function tagToCriterion(tag) {
  const m = /^wcag(\d)(\d)(\d+)$/.exec(tag);
  return m ? `${m[1]}.${m[2]}.${m[3]}` : null;
}

async function ensureInjected(page) {
  const has = await page.evaluate(() => ({ axe: !!window.axe, util: !!window.__a11y })).catch(() => ({}));
  if (!has.util) await page.evaluate(PAGE_UTILS_SOURCE);
  if (!has.axe) await page.evaluate(AXE_SOURCE);
}

function contrastData(n) {
  for (const c of [...(n.any || []), ...(n.all || []), ...(n.none || [])]) {
    const d = c.data;
    if (d && d.fgColor && d.bgColor) {
      return { fg: d.fgColor, bg: d.bgColor, ratio: d.contrastRatio, expected: d.expectedContrastRatio, fontSize: d.fontSize, fontWeight: d.fontWeight };
    }
  }
  return null;
}

function mapRule(en, it, kind) {
  const impact = en.impact || 'minor';
  return {
    id: en.id,
    kind,
    impact,
    criteria: en.tags.map(tagToCriterion).filter(Boolean),
    helpUrl: en.helpUrl,
    text: {
      en: { title: en.help, description: en.description },
      it: { title: it ? it.help : en.help, description: it ? it.description : en.description },
    },
    nodes: en.nodes.map((n, i) => {
      const nIt = it && it.nodes[i] && it.nodes[i].html === n.html ? it.nodes[i] : null;
      const node = {
        selector: n.target.map((t) => (Array.isArray(t) ? t.join(' >>> ') : t)).join(' ⟶ iframe ⟶ '),
        target: n.target,
        html: n.html.length > 1200 ? n.html.slice(0, 1200) + '…' : n.html,
        summary: { en: n.failureSummary || '', it: (nIt ? nIt.failureSummary : n.failureSummary) || '' },
        impact: n.impact || impact,
      };
      if (en.id === 'color-contrast' || en.id === 'color-contrast-enhanced' || en.id === 'link-in-text-block') {
        const cd = contrastData(n);
        if (cd) node.contrast = cd;
      }
      return node;
    }),
  };
}

function customRule(id, kind, nodes) {
  const r = CUSTOM_RULES[id];
  return {
    id, kind, impact: r.impact, criteria: r.criteria, helpUrl: r.helpUrl, custom: true,
    text: { it: r.it, en: r.en },
    nodes: nodes.map((n) => ({
      selector: n.selector, target: [n.selector], html: n.html,
      summary: { it: describeDetail(id, n.detail, 'it'), en: describeDetail(id, n.detail, 'en') },
      impact: r.impact, detail: n.detail,
    })),
  };
}

function describeDetail(id, d = {}, lang) {
  const it = lang === 'it';
  if (id === 'dyn-focus-not-in-dialog') return it ? `Il focus si trova su: ${d.focusedElement}` : `Focus is on: ${d.focusedElement}`;
  if (id === 'dyn-message-not-announced') return (it ? 'Testo comparso: ' : 'Text that appeared: ') + `"${d.text}"`;
  if (id === 'dyn-reflow') return it ? `Larghezza contenuto ${d.scrollWidth}px su viewport di ${d.viewport}px` : `Content width ${d.scrollWidth}px on a ${d.viewport}px viewport`;
  if (id === 'wcag22-focus-obscured') return it ? `Coperto da: ${d.coveredBy}` : `Covered by: ${d.coveredBy}`;
  if (id === 'wcag22-paste-blocked') return it ? 'Incollare nel campo viene impedito dalla pagina.' : 'The page prevents pasting into this field.';
  if (id === 'wcag22-autocomplete-off') return it ? 'autocomplete="off": il gestore di password potrebbe non compilare il campo.' : 'autocomplete="off": the password manager may not fill this field.';
  if (id === 'wcag22-auth-captcha') return it ? 'CAPTCHA nello stesso modulo del campo password.' : 'CAPTCHA in the same form as the password field.';
  if (id === 'aaa-target-size') {
    const size = it ? `Dimensione ${d.width}×${d.height} px (minimo 44×44)` : `Size ${d.width}×${d.height} px (minimum 44×44)`;
    if (d.exception === 'native') return size + (it ? '. Controllo nativo con la dimensione predefinita del browser: se l\'autore non l\'ha modificata rientra nell\'eccezione, da verificare.' : '. Native control at the browser\'s default size: if the author did not change it the exception applies; check it.');
    if (d.exception === 'equivalent') return size + (it ? '. Nella pagina c\'è un link allo stesso indirizzo di almeno 44×44 px: se è equivalente rientra nell\'eccezione, da verificare.' : '. The page has a link to the same address of at least 44×44 px: if equivalent the exception applies; check it.');
    return size;
  }
  if (id === 'aaa-focus-obscured') return it ? `In parte coperto da: ${d.coveredBy}` : `Partly covered by: ${d.coveredBy}`;
  if (id === 'wcag22-dragging') return it ? 'Verifica che la stessa funzione si possa usare con clic o tocchi singoli.' : 'Check the same function works with single clicks or taps.';
  if (documents.RULES[id]) return documents.describe(id, d, lang);
  return '';
}

/**
 * Analizza la pagina nello stato corrente.
 * opts: { includeBestPractices, dynamic (controlli su stati dinamici), screenshots, pageScreenshot }
 */
async function analyzePage(page, opts = {}) {
  const started = Date.now();
  await ensureInjected(page);
  const version = opts.version === '2.1' ? '2.1' : '2.2';
  const levels = cleanLevels(opts.levels);
  const baseTags = axeTags(version, levels);
  const tags = opts.includeBestPractices ? [...baseTags, 'best-practice'] : baseTags;
  const runAxe = (locale) =>
    page.evaluate(async ({ locale, tags }) => {
      if (locale) window.axe.configure({ locale }); else window.axe.reset();
      const r = await window.axe.run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations', 'incomplete'], elementRef: false });
      // Regole effettivamente eseguite (anche quelle superate o non applicabili): servono al confronto tra scansioni
      const ran = [...r.violations, ...r.incomplete, ...r.passes, ...r.inapplicable].map((x) => x.id);
      return { violations: r.violations, incomplete: r.incomplete, ran };
    }, { locale, tags });
  const en = await runAxe(null);
  const it = await runAxe(AXE_LOCALE_IT);

  const merge = (listEn, listIt, kind) => listEn.map((r) => mapRule(r, listIt.find((x) => x.id === r.id), kind));
  const violations = merge(en.violations, it.violations, 'violation');
  const incomplete = merge(en.incomplete, it.incomplete, 'incomplete');

  // Controlli dinamici (focus nelle modali, messaggi non annunciati, reflow)
  if (opts.dynamic !== false) {
    const dyn = await page.evaluate(() => window.__a11y.checkDynamic()).catch(() => []);
    const byRule = {};
    for (const d of dyn) (byRule[d.rule + '|' + d.kind] = byRule[d.rule + '|' + d.kind] || []).push(d);
    for (const [k, nodes] of Object.entries(byRule)) {
      const [id, kind] = k.split('|');
      (kind === 'violation' ? violations : incomplete).push(customRule(id, kind, nodes));
    }
  }

  // Dettagli per il Code Inspector: XPath, attributi, nome e ruolo accessibili
  const targets = [];
  for (const r of [...violations, ...incomplete]) for (const n of r.nodes) if (n.target.length === 1 && typeof n.target[0] === 'string') targets.push(n.target[0]);
  const details = await page.evaluate((sels) => sels.map((s) => window.__a11y.describe(s)), [...new Set(targets)]).catch(() => []);
  const detailMap = new Map([...new Set(targets)].map((s, i) => [s, details[i]]));
  for (const r of [...violations, ...incomplete]) for (const n of r.nodes) {
    const d = n.target.length === 1 ? detailMap.get(n.target[0]) : null;
    if (d) n.inspect = d;
  }

  const sort = (a, b) => IMPACT_ORDER[a.impact] - IMPACT_ORDER[b.impact] || b.nodes.length - a.nodes.length;
  violations.sort(sort);
  incomplete.sort(sort);
  // In WCAG 2.2 il criterio 4.1.1 è obsoleto: tolto dalle regole che lo citano insieme ad altri
  if (version === '2.2') for (const r of [...violations, ...incomplete]) r.criteria = r.criteria.filter((c) => c !== '4.1.1');

  const dynamic = opts.dynamic !== false;
  const wcag22Ran = !!(opts.wcag22Checks && (version === '2.2' || levels.includes('AAA')));
  const customRan = Object.keys(CUSTOM_RULES).filter((id) => (id.startsWith('dyn-') ? dynamic : !!wcag22.RULES[id] && wcag22Ran)
    && criteriaInScope(CUSTOM_RULES[id].criteria, version, levels));
  const result = {
    finalUrl: page.url(),
    title: await page.title().catch(() => ''),
    engine: `axe-core ${AXE_VERSION}`,
    standard: standardLabel(version, levels),
    levels,
    // Profilo effettivo della scansione: il confronto considera solo le regole eseguite in entrambe
    profile: { version, levels, bestPractices: !!opts.includeBestPractices, dynamic, wcag22Checks: wcag22Ran, documents: false,
      rules: [...new Set([...en.ran, ...customRan])].sort() },
    violations,
    incomplete,
    durationMs: Date.now() - started,
  };
  if (opts.screenshots !== false) await attachScreenshots(page, violations);
  // Controlli WCAG 2.2 che spostano il focus: dopo le schermate, solo nella scansione singola
  if (opts.wcag22Checks && (version === '2.2' || levels.includes('AAA'))) {
    const found = await wcag22.runWcag22Checks(page, { aa: levels.includes('AA'), aaa: levels.includes('AAA'), v22: version === '2.2' });
    const byRule = {};
    for (const d of found) (byRule[d.rule + '|' + d.kind] = byRule[d.rule + '|' + d.kind] || []).push(d);
    for (const [k, nodes] of Object.entries(byRule)) {
      const [id, kind] = k.split('|');
      (kind === 'violation' ? violations : incomplete).push(customRule(id, kind, nodes));
    }
    violations.sort(sort);
    incomplete.sort(sort);
  }
  if (opts.pageScreenshot !== false) {
    result.pageScreenshot = (await page.screenshot({ type: 'jpeg', quality: 55 }).catch(() => null))?.toString('base64') || null;
  }
  result.violations = filterLevels(result.violations, levels);
  result.incomplete = filterLevels(result.incomplete, levels);
  return result;
}

async function attachScreenshots(page, violations) {
  let count = 0;
  for (const v of violations) {
    for (const el of v.nodes.slice(0, 3)) {
      if (count >= MAX_SCREENSHOTS) return;
      const t = el.target;
      if (t.length !== 1 || typeof t[0] !== 'string' || ['html', 'body', 'head'].includes(t[0])) continue;
      try {
        const loc = page.locator(t[0]).first();
        if (!(await loc.isVisible({ timeout: 500 }))) continue;
        const box = await loc.boundingBox();
        if (!box || box.width < 2 || box.height < 2 || box.width * box.height > 900 * 600) continue;
        el.screenshot = (await loc.screenshot({ type: 'jpeg', quality: 70, timeout: 2000, animations: 'disabled' })).toString('base64');
        count++;
      } catch { /* elemento non catturabile */ }
    }
  }
}

module.exports = { analyzePage, customRule, filterLevels, criteriaInScope, CUSTOM_RULES, AXE_VERSION, WCAG_TAGS, standardLabel };
