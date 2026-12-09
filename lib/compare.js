'use strict';

// Confronto tra due scansioni della stessa pagina (pre-fix / post-fix).
// Una regola viene confrontata solo se è stata eseguita in entrambe le scansioni: altrimenti è "non verificata"
// (es. AAA attivo solo nella prima scansione: la violazione AAA non può risultare corretta).
const { profileOf, ranIn } = require('./scope');

// Posizione di un'occorrenza nella pagina
const posKey = (n) => (n.inspect && n.inspect.xpath) || n.selector;

/*
 * Abbina le occorrenze di una regola tra le due scansioni.
 * - Regole sulla pagina: per posizione.
 * - Regole sui documenti collegati: prima per indirizzo del PDF (un link spostato resta lo stesso
 *   documento), poi per posizione per distinguere più link allo stesso PDF; i link rimasti dello
 *   stesso PDF si abbinano in ordine.
 */
function matchNodes(bList, aList, doc) {
  if (!doc) {
    const aKeys = new Set(aList.map(posKey));
    const bKeys = new Set(bList.map(posKey));
    return { fixed: bList.filter((n) => !aKeys.has(posKey(n))), added: aList.filter((n) => !bKeys.has(posKey(n))), remaining: aList.filter((n) => bKeys.has(posKey(n))) };
  }
  const group = (list) => list.reduce((m, n) => m.set(nodeUrl(n) || '', [...(m.get(nodeUrl(n) || '') || []), n]), new Map());
  const gb = group(bList);
  const ga = group(aList);
  const out = { fixed: [], added: [], remaining: [] };
  for (const url of new Set([...gb.keys(), ...ga.keys()])) {
    let bs = [...(gb.get(url) || [])];
    let as = [...(ga.get(url) || [])];
    for (const n of [...as]) {
      const i = bs.findIndex((x) => posKey(x) === posKey(n));
      if (i >= 0) { out.remaining.push(n); bs.splice(i, 1); as = as.filter((x) => x !== n); }
    }
    const k = Math.min(bs.length, as.length);
    out.remaining.push(...as.slice(0, k));
    out.fixed.push(...bs.slice(k));
    out.added.push(...as.slice(k));
    bs = []; as = [];
  }
  return out;
}
const DOC_RULES = new Set(Object.keys(require('./documents').RULES));
const TEXT_RULES = new Set(['pdf-image-only', 'pdf-pages-no-text']);
// Quale controllo sul documento produce ciascuna regola
const RULE_CHECK = { 'pdf-no-lang': 'lang', 'pdf-no-title': 'title', 'pdf-title-hidden': 'title', 'pdf-image-only': 'text', 'pdf-pages-no-text': 'text', 'pdf-untagged': 'tagged', 'pdf-access-blocked': 'access' };

// Esito della verifica di un documento collegato in una scansione: null se è stato analizzato
// (per le regole sul testo: per intero), altrimenti il motivo per cui non è verificabile.
function docGap(report, url, ruleId) {
  const d = (report.documents || []).find((x) => x.url === url);
  if (!d) return { reason: 'missing' };
  if (d.status !== 'ok') return { reason: d.status === 'error' ? (d.error || 'download') : d.status, httpStatus: d.httpStatus || null };
  // Controllo saltato su questo documento (es. PDF cifrato: lingua e titolo non leggibili)
  const check = RULE_CHECK[ruleId];
  if (check && Array.isArray(d.unchecked) && d.unchecked.includes(check) && check !== 'text') {
    return { reason: d.encrypted ? 'encrypted' : 'not_checked', check };
  }
  if (check && d.encrypted && (check === 'lang' || check === 'title') && !Array.isArray(d.unchecked)) return { reason: 'encrypted', check };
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
    const isDoc = DOC_RULES.has(id);
    const m = matchNodes(b ? b.nodes : [], a ? a.nodes : [], isDoc);
    let { fixed, added } = m;
    const remaining = m.remaining.map(slim);
    // per i documenti l'occorrenza "da verificare" si riconosce dall'indirizzo del PDF
    const incKey = (n) => (isDoc && nodeUrl(n) ? 'u:' + nodeUrl(n) : 'p:' + posKey(n));
    // Documenti collegati: un problema sparito conta come corretto solo se il documento è stato
    // analizzato anche nell'altra scansione (non se il download è fallito, es. HTTP 503).
    const unverified = [];
    // Un'occorrenza passata a "da verificare" nell'altra scansione non è né risolta né nuova
    if (comparable) {
      const incKeys = (rep) => new Set(((rep.incomplete || []).find((x) => x.id === id) || { nodes: [] }).nodes.map(incKey));
      const aInc = incKeys(after);
      const bInc = incKeys(before);
      fixed = fixed.filter((n) => (aInc.has(incKey(n)) ? (unverified.push({ ...slim(n), url: nodeUrl(n), side: 'after', reason: 'incomplete' }), false) : true));
      added = added.filter((n) => (bInc.has(incKey(n)) ? (unverified.push({ ...slim(n), url: nodeUrl(n), side: 'before', reason: 'incomplete' }), false) : true));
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
      // occorrenze con esito conclusivo in entrambe le scansioni (escluse quelle in attesa di verifica)
      beforeConclusive: (b ? b.nodes.length : 0) - unverified.filter((u) => u.side === 'after').length,
      afterConclusive: (a ? a.nodes.length : 0) - unverified.filter((u) => u.side === 'before').length,
      notRunIn: comparable ? null : (!ranIn(ref, pb) ? 'before' : 'after'),
    };
  });
  const order = { new: 0, regressed: 1, changed: 2, unchanged: 3, improved: 4, fixed: 5, not_verified: 6 };
  rules.sort((x, y) => order[x.status] - order[y.status] || y.after - x.after);
  // I totali considerano solo le regole confrontabili e le occorrenze con esito conclusivo in
  // entrambe le scansioni: quelle in attesa di verifica sono contate a parte (unverifiedElements).
  const cmpRules = rules.filter((r) => r.status !== 'not_verified');
  const side = (k) => ({
    rules: cmpRules.filter((r) => r[k] > 0).length,
    elements: cmpRules.reduce((s, r) => s + r[k], 0),
    critical: cmpRules.filter((r) => r.impact === 'critical').reduce((s, r) => s + r[k], 0),
  });
  const sameScope = pb.version === pa.version && sameList(pb.levels, pa.levels)
    && !!pb.bestPractices === !!pa.bestPractices && !!pb.documents === !!pa.documents && !!pb.wcag22Checks === !!pa.wcag22Checks
    && !pb.legacy && !pa.legacy && sameList(pb.rules || [], pa.rules || []);
  return {
    scope: { before: scopeInfo(pb), after: scopeInfo(pa), same: sameScope, notVerified: rules.filter((r) => r.status === 'not_verified').length },
    totals: {
      before: side('beforeConclusive'),
      after: side('afterConclusive'),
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
