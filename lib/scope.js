'use strict';

// Ambito di una scansione: quali criteri e regole sono stati davvero verificati.
require('../public/wcag-data.js');
const { CRITERIA } = globalThis.WCAG_DATA;

// Vero se almeno un criterio rientra nella versione e nei livelli scelti
function criteriaInScope(criteria, version, levels) {
  return (criteria || []).some((c) => {
    const d = CRITERIA[c];
    if (!d || !levels.includes(d.level)) return false;
    if (version === '2.2' && d.obsolete) return false;
    return Number(d.since || '2.0') <= Number(version);
  });
}

// Profilo di un report; per i report salvati prima della 0.5.2 lo ricostruisce da standard e livelli
function profileOf(r) {
  if (r.profile && typeof r.profile === 'object') return r.profile;
  const version = /\b2\.1\b/.test(r.standard || 'WCAG 2.1') ? '2.1' : '2.2';
  const levels = Array.isArray(r.levels) && r.levels.length ? r.levels : ['A', 'AA'];
  return { version, levels, rules: null, legacy: true };
}

// La regola è stata eseguita in quella scansione?
function ranIn(rule, p) {
  if (Array.isArray(p.rules)) return p.rules.includes(rule.id);
  if (!rule.criteria || !rule.criteria.length) return false; // buona pratica: non sappiamo se era attiva
  return criteriaInScope(rule.criteria, p.version, p.levels);
}

module.exports = { criteriaInScope, profileOf, ranIn };
