'use strict';

// Confronto tra due scansioni della stessa pagina (pre-fix / post-fix).
const nodeKey = (n) => (n.inspect && n.inspect.xpath) || n.selector;

function compareReports(before, after) {
  const ruleIds = [...new Set([...before.violations, ...after.violations].map((r) => r.id))];
  const rules = ruleIds.map((id) => {
    const b = before.violations.find((r) => r.id === id);
    const a = after.violations.find((r) => r.id === id);
    const bKeys = new Map((b ? b.nodes : []).map((n) => [nodeKey(n), n]));
    const aKeys = new Map((a ? a.nodes : []).map((n) => [nodeKey(n), n]));
    const fixed = [...bKeys].filter(([k]) => !aKeys.has(k)).map(([, n]) => slim(n));
    const added = [...aKeys].filter(([k]) => !bKeys.has(k)).map(([, n]) => slim(n));
    const remaining = [...aKeys].filter(([k]) => bKeys.has(k)).map(([, n]) => slim(n));
    let status = 'unchanged';
    if (!a) status = 'fixed';
    else if (!b) status = 'new';
    else if (added.length && !fixed.length) status = 'regressed';
    else if (fixed.length && !added.length) status = 'improved';
    else if (fixed.length && added.length) status = 'changed';
    const ref = a || b;
    return {
      id, status, impact: ref.impact, criteria: ref.criteria, text: ref.text, helpUrl: ref.helpUrl,
      before: b ? b.nodes.length : 0, after: a ? a.nodes.length : 0, fixed, added, remaining,
    };
  });
  const order = { new: 0, regressed: 1, changed: 2, unchanged: 3, improved: 4, fixed: 5 };
  rules.sort((x, y) => order[x.status] - order[y.status] || y.after - x.after);
  const count = (r) => r.violations.reduce((s, v) => s + v.nodes.length, 0);
  const crit = (r) => r.violations.filter((v) => v.impact === 'critical').reduce((s, v) => s + v.nodes.length, 0);
  return {
    totals: {
      before: { rules: before.violations.length, elements: count(before), critical: crit(before) },
      after: { rules: after.violations.length, elements: count(after), critical: crit(after) },
      fixedElements: rules.reduce((s, r) => s + r.fixed.length, 0),
      newElements: rules.reduce((s, r) => s + r.added.length, 0),
      fixedRules: rules.filter((r) => r.status === 'fixed').length,
      newRules: rules.filter((r) => r.status === 'new').length,
    },
    rules,
  };
}

const slim = (n) => ({ selector: n.selector, html: n.html, xpath: n.inspect ? n.inspect.xpath : null });

module.exports = { compareReports };
