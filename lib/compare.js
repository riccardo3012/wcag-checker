'use strict';

// Confronto tra due scansioni della stessa pagina (pre-fix / post-fix).
// Una regola viene confrontata solo se è stata eseguita in entrambe le scansioni: altrimenti è "non verificata"
// (es. AAA attivo solo nella prima scansione: la violazione AAA non può risultare corretta).
const { profileOf, ranIn } = require('./scope');

// Chiave di un'occorrenza: posizione nella pagina e, per i documenti collegati, anche l'indirizzo
// del documento (due link riordinati non devono scambiarsi i PDF).
const nodeKey = (n) => `${(n.detail && n.detail.url) || ''}|${(n.inspect && n.inspect.xpath) || n.selector}`;
const DOC_RULES = new Set(Object.keys(require('./documents').RULES));
const TEXT_RULES = new Set(['pdf-image-only', 'pdf-pages-no-text']);

// Esito della verifica di un documento collegato in una scansione: null se è stato analizzato
// (per le regole sul testo: per intero), altrimenti il motivo per cui non è verificabile.
function docGap(report, url, ruleId) {
  const d = (report.documents || []).find((x) => x.url === url);
  if (!d) return { reason: 'missing' };
  if (d.status !== 'ok') return { reason: d.status === 'error' ? (d.error || 'download') : d.status, httpStatus: d.httpStatus || null };
  if (TEXT_RULES.has(ruleId)) {
    if (d.unreadablePages) return { reason: 'unreadable', unreadablePages: d.unreadablePages, pages: d.pages || null };
    if ((d.pagesChecked && d.pages && d.pagesChecked < d.pages) || d.textComplete === false) return { reason: 'partial', pagesChecked: d.pagesChecked || 0, pages: d.pages || null };
  }
  return null;
}
const nodeUrl = (n) => (n.detail && n.detail.url) || null;

function compareReports(before, after) {
  const pb = profileOf(before);
  const pa = profileOf(after);
  const ruleIds = [...new Set([...before.violations, ...after.violations].map((r) => r.id))];
  const rules = ruleIds.map((id) => {
    const b = before.violations.find((r) => r.id === id);
    const a = after.violations.find((r) => r.id === id);
    const ref = a || b;
    const comparable = (a && b) || (ranIn(ref, pb) && ranIn(ref, pa));
    const bKeys = new Map((b ? b.nodes : []).map((n) => [nodeKey(n), n]));
    const aKeys = new Map((a ? a.nodes : []).map((n) => [nodeKey(n), n]));
    let fixed = [...bKeys].filter(([k]) => !aKeys.has(k)).map(([, n]) => n);
    let added = [...aKeys].filter(([k]) => !bKeys.has(k)).map(([, n]) => n);
    const remaining = [...aKeys].filter(([k]) => bKeys.has(k)).map(([, n]) => slim(n));
    // Documenti collegati: un problema sparito conta come corretto solo se il documento è stato
    // analizzato anche nell'altra scansione (non se il download è fallito, es. HTTP 503).
    const unverified = [];
    // Un'occorrenza passata a "da verificare" nell'altra scansione non è né risolta né nuova
    if (comparable) {
      const incKeys = (rep) => new Set(((rep.incomplete || []).find((x) => x.id === id) || { nodes: [] }).nodes.map(nodeKey));
      const aInc = incKeys(after);
      const bInc = incKeys(before);
      fixed = fixed.filter((n) => (aInc.has(nodeKey(n)) ? (unverified.push({ ...slim(n), url: nodeUrl(n), side: 'after', reason: 'incomplete' }), false) : true));
      added = added.filter((n) => (bInc.has(nodeKey(n)) ? (unverified.push({ ...slim(n), url: nodeUrl(n), side: 'before', reason: 'incomplete' }), false) : true));
    }
    if (comparable && DOC_RULES.has(id)) {
      // side: in quale scansione manca la verifica (after = il problema risulta ancora aperto)
      const split = (list, other, side) => list.filter((n) => {
        const gap = nodeUrl(n) ? docGap(other, nodeUrl(n), id) : null;
        if (gap) unverified.push({ ...slim(n), url: nodeUrl(n), side, ...gap });
        return !gap;
      });
      fixed = split(fixed, after, 'after');
      added = split(added, before, 'before');
    }
    fixed = fixed.map(slim);
    added = added.map(slim);
    let status = 'unchanged';
    if (!comparable) { status = 'not_verified'; fixed = []; added = []; }
    else if (!fixed.length && !added.length && !remaining.length && unverified.length) status = 'not_verified';
    else if (!a && !unverified.length) status = 'fixed';
    else if (!b && !unverified.length) status = 'new';
    else if (added.length && !fixed.length) status = 'regressed';
    else if (fixed.length && !added.length) status = 'improved';
    else if (fixed.length && added.length) status = 'changed';
    return {
      id, status, impact: ref.impact, criteria: ref.criteria, text: ref.text, helpUrl: ref.helpUrl,
      before: b ? b.nodes.length : 0, after: a ? a.nodes.length : 0, fixed, added, remaining, unverified,
      notRunIn: comparable ? null : (!ranIn(ref, pb) ? 'before' : 'after'),
    };
  });
  const order = { new: 0, regressed: 1, changed: 2, unchanged: 3, improved: 4, fixed: 5, not_verified: 6 };
  rules.sort((x, y) => order[x.status] - order[y.status] || y.after - x.after);
  // I totali considerano solo le regole confrontabili
  const cmp = new Set(rules.filter((r) => r.status !== 'not_verified').map((r) => r.id));
  const inCmp = (r) => r.violations.filter((v) => cmp.has(v.id));
  const count = (r) => inCmp(r).reduce((s, v) => s + v.nodes.length, 0);
  const crit = (r) => inCmp(r).filter((v) => v.impact === 'critical').reduce((s, v) => s + v.nodes.length, 0);
  const sameScope = pb.version === pa.version && sameList(pb.levels, pa.levels)
    && !!pb.bestPractices === !!pa.bestPractices && !!pb.documents === !!pa.documents && !!pb.wcag22Checks === !!pa.wcag22Checks
    && !pb.legacy && !pa.legacy && sameList(pb.rules || [], pa.rules || []);
  return {
    scope: { before: scopeInfo(pb), after: scopeInfo(pa), same: sameScope, notVerified: rules.filter((r) => r.status === 'not_verified').length },
    totals: {
      before: { rules: inCmp(before).length, elements: count(before), critical: crit(before) },
      after: { rules: inCmp(after).length, elements: count(after), critical: crit(after) },
      fixedElements: rules.reduce((s, r) => s + r.fixed.length, 0),
      newElements: rules.reduce((s, r) => s + r.added.length, 0),
      fixedRules: rules.filter((r) => r.status === 'fixed').length,
      newRules: rules.filter((r) => r.status === 'new').length,
      notVerified: rules.filter((r) => r.status === 'not_verified').length,
      unverifiedElements: rules.reduce((s, r) => s + r.unverified.length, 0),
    },
    rules,
  };
}

const sameList = (x, y) => x.length === y.length && [...x].sort().join() === [...y].sort().join();
const scopeInfo = (p) => ({ version: p.version, levels: p.levels, bestPractices: !!p.bestPractices, documents: !!p.documents,
  wcag22Checks: !!p.wcag22Checks, rules: Array.isArray(p.rules) ? p.rules.length : null, legacy: !!p.legacy });
const slim = (n) => ({ selector: n.selector, html: n.html, xpath: n.inspect ? n.inspect.xpath : null });

module.exports = { compareReports };
