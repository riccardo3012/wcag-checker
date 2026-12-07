'use strict';

// Indicatori per QA Lead / Test Manager, a livello di progetto e release.
require('../public/wcag-data.js');
const { CRITERIA, criteriaFor, VERSIONS, DEFAULT_VERSION } = globalThis.WCAG_DATA;
const db = require('./db');
const testcases = require('./testcases');
const { flows, runs } = require('./flows');

const scans = db.collection('scans', { summarize: scanSummary, columns: (s) => ({ ts: s.scannedAt, parent: s.pageKey }) });

function scanSummary(s) {
  const perImpact = { critical: 0, serious: 0, moderate: 0, minor: 0 };
  let elements = 0;
  for (const v of s.violations) { perImpact[v.impact] += v.nodes.length; elements += v.nodes.length; }
  return {
    id: s.id, name: s.name, project: s.project || '', release: s.release || '', notes: s.notes || '', demo: !!s.demo,
    pageKey: s.pageKey, finalUrl: s.finalUrl, title: s.title, scannedAt: s.scannedAt, savedAt: s.savedAt, env: s.env || null,
    totals: { rules: s.violations.length, elements, perImpact, incomplete: (s.incomplete || []).length },
    rules: s.violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length, criteria: v.criteria, title: v.text })),
  };
}

const inScope = (x, { project, release }) => (!project || x.project === project) && (!release || x.release === release);

function latestPerPage(list) {
  const m = new Map();
  for (const s of list) {
    const cur = m.get(s.pageKey);
    if (!cur || s.scannedAt > cur.scannedAt) m.set(s.pageKey, s);
  }
  return [...m.values()];
}

async function projects() {
  const p = new Map();
  const add = (x) => {
    if (!x.project) return;
    if (!p.has(x.project)) p.set(x.project, new Set());
    if (x.release) p.get(x.project).add(x.release);
  };
  const [a, b, c] = await Promise.all([scans.list(), testcases.list(), flows.list()]);
  [...a, ...b, ...c].forEach(add);
  return [...p].map(([name, rel]) => ({ name, releases: [...rel].sort() })).sort((a, b) => a.name.localeCompare(b.name));
}

async function compute(scope = {}) {
  const projectScans = await scans.list({ project: scope.project });
  const projectTcs = await testcases.list({ project: scope.project });
  const allScans = projectScans.filter((s) => inScope(s, scope));
  const latest = latestPerPage(allScans);
  const tcs = projectTcs.filter((t) => inScope(t, scope));
  const flowRuns = await runs.list({ project: scope.project, release: scope.release });
  const latestRuns = [...new Map(flowRuns.sort((a, b) => a.runAt.localeCompare(b.runAt)).map((r) => [r.flowId, r])).values()];

  // Casi di test
  const tc = { total: tcs.length, pass: 0, fail: 0, blocked: 0, na: 0, not_run: 0 };
  tcs.forEach((t) => { tc[t.status] = (tc[t.status] || 0) + 1; });
  const executed = tc.pass + tc.fail + tc.blocked + tc.na;
  const evaluable = tc.pass + tc.fail;

  // Difetti: casi di test falliti + regole violate (ultima scansione di ogni pagina) + regole nei flussi
  const failedTcs = tcs.filter((t) => t.status === 'fail');
  const autoDefects = latest.flatMap((s) => s.rules.map((r) => ({ page: s.finalUrl, ...r })));
  const flowDefects = latestRuns.reduce((n, r) => n + (r.totals ? r.totals.rules : 0), 0);
  const critical = failedTcs.filter((t) => t.severity === 'critical').length + autoDefects.filter((d) => d.impact === 'critical').length;

  // Andamento difetti nel tempo: per ogni giorno, somma dell'ultima scansione nota di ogni pagina
  const days = [...new Set(allScans.map((s) => s.scannedAt.slice(0, 10)))].sort();
  const trend = days.map((d) => {
    const upTo = latestPerPage(allScans.filter((s) => s.scannedAt.slice(0, 10) <= d));
    return {
      date: d,
      elements: upTo.reduce((n, s) => n + s.totals.elements, 0),
      rules: upTo.reduce((n, s) => n + s.totals.rules, 0),
      critical: upTo.reduce((n, s) => n + s.totals.perImpact.critical, 0),
    };
  });

  // Confronto release (solo se lo scope non ne fissa una)
  const relNames = [...new Set([...projectScans, ...projectTcs].filter((x) => (!scope.project || x.project === scope.project) && x.release).map((x) => x.release))].sort();
  const releases = scope.release ? [] : relNames.map((rel) => {
    const ls = latestPerPage(projectScans.filter((s) => inScope(s, { project: scope.project, release: rel })));
    const rt = projectTcs.filter((t) => t.release === rel);
    const p = rt.filter((t) => t.status === 'pass').length;
    const f = rt.filter((t) => t.status === 'fail').length;
    return {
      release: rel,
      rules: ls.reduce((n, s) => n + s.totals.rules, 0),
      elements: ls.reduce((n, s) => n + s.totals.elements, 0),
      critical: ls.reduce((n, s) => n + s.totals.perImpact.critical, 0),
      tcTotal: rt.length, tcExecuted: rt.filter((t) => t.status !== 'not_run').length,
      passRate: p + f ? Math.round((p / (p + f)) * 100) : null,
    };
  });

  // Copertura per criterio WCAG
  const version = VERSIONS.includes(scope.version) ? scope.version : DEFAULT_VERSION;
  const criteria = criteriaFor(version).map((c) => {
    const ct = tcs.filter((t) => t.criterion === c);
    const auto = autoDefects.filter((d) => (d.criteria || []).includes(c)).reduce((n, d) => n + d.n, 0);
    const st = ct.some((t) => t.status === 'fail') || auto ? 'fail'
      : ct.length && ct.every((t) => t.status === 'pass' || t.status === 'na') ? 'pass'
        : ct.some((t) => t.status === 'blocked') ? 'blocked'
          : ct.length ? 'partial' : 'none';
    return { criterion: c, level: CRITERIA[c].level, principle: CRITERIA[c].principle, tests: ct.length, autoElements: auto, status: st };
  });

  // Pagine: ultima scansione e variazione rispetto alla precedente
  const pages = latest.map((s) => {
    const prev = allScans.filter((x) => x.pageKey === s.pageKey && x.scannedAt < s.scannedAt).sort((a, b) => b.scannedAt.localeCompare(a.scannedAt))[0];
    return { pageKey: s.pageKey, url: s.finalUrl, title: s.title, scanId: s.id, scannedAt: s.scannedAt, ...s.totals, delta: prev ? s.totals.elements - prev.totals.elements : null, prevId: prev ? prev.id : null };
  }).sort((a, b) => b.perImpact.critical - a.perImpact.critical || b.elements - a.elements);

  // Regole più frequenti
  const ruleAgg = new Map();
  for (const d of autoDefects) {
    const cur = ruleAgg.get(d.id) || { id: d.id, impact: d.impact, title: d.title, criteria: d.criteria, pages: 0, elements: 0 };
    cur.pages++; cur.elements += d.n;
    ruleAgg.set(d.id, cur);
  }

  return {
    scope,
    kpi: {
      executionProgress: tc.total ? Math.round((executed / tc.total) * 100) : null,
      passRate: evaluable ? Math.round((tc.pass / evaluable) * 100) : null,
      openDefects: failedTcs.length + autoDefects.length + flowDefects,
      criticalDefects: critical,
      pagesScanned: latest.length,
      scans: allScans.length,
      flows: latestRuns.length,
    },
    testcases: tc,
    defects: { manual: failedTcs.length, automated: autoDefects.length, flows: flowDefects },
    trend, releases, criteria, version, pages,
    topRules: [...ruleAgg.values()].sort((a, b) => b.elements - a.elements).slice(0, 10),
    flowRuns: latestRuns.map((r) => ({ flowId: r.flowId, flowName: r.flowName, runAt: r.runAt, status: r.status, totals: r.totals, id: r.id })),
    failedTests: failedTcs.map((t) => ({ id: t.id, title: t.title, criterion: t.criterion, severity: t.severity, executedAt: t.executedAt, tester: t.tester, defect: t.defect })),
  };
}

// --- Dati dimostrativi ------------------------------------------------------------
const DEMO_PROJECT = 'Demo – Portale clienti';
async function seedDemo() {
  await removeDemo();
  const axe = require('axe-core');
  const itLocale = require('axe-core/locales/it.json');
  const meta = Object.fromEntries(axe.getRules().map((r) => [r.ruleId, r]));
  const crit = (id) => meta[id].tags.map((t) => { const m = /^wcag(\d)(\d)(\d+)$/.exec(t); return m ? `${m[1]}.${m[2]}.${m[3]}` : null; }).filter(Boolean);
  const mk = (id, impact, n) => ({
    id, kind: 'violation', impact, criteria: crit(id), helpUrl: meta[id].helpUrl,
    text: { en: { title: meta[id].help, description: meta[id].description }, it: { title: itLocale.rules[id]?.help || meta[id].help, description: itLocale.rules[id]?.description || meta[id].description } },
    nodes: Array.from({ length: n }, (_, i) => ({ selector: `#demo-${id}-${i}`, target: [`#demo-${id}-${i}`], html: `<div id="demo-${id}-${i}">…</div>`, summary: { it: '', en: '' }, impact })),
  });
  const pages = ['https://demo.example/', 'https://demo.example/login', 'https://demo.example/area-clienti'];
  const plan = {
    'R1.0': [['color-contrast', 'serious', 14], ['image-alt', 'critical', 6], ['label', 'critical', 4], ['link-name', 'serious', 5], ['button-name', 'critical', 3], ['html-has-lang', 'serious', 1]],
    'R1.1': [['color-contrast', 'serious', 8], ['image-alt', 'critical', 2], ['label', 'critical', 2], ['link-name', 'serious', 3], ['aria-valid-attr-value', 'critical', 1]],
    'R1.2': [['color-contrast', 'serious', 3], ['link-name', 'serious', 1], ['region', 'moderate', 2]].filter(([id]) => meta[id]),
  };
  const base = Date.now() - 40 * 86400000;
  const demoScans = [];
  Object.entries(plan).forEach(([rel, rules], ri) => {
    pages.forEach((url, pi) => {
      const day = new Date(base + (ri * 14 + pi * 2) * 86400000).toISOString();
      const vs = rules.filter((_, k) => (k + pi) % 3 !== 2).map(([id, imp, n]) => mk(id, imp, Math.max(1, Math.round(n * (1 - pi * 0.2)))));
      demoScans.push({
        id: db.newId('scan'), demo: true, name: `${rel} – ${new URL(url).pathname}`, project: DEMO_PROJECT, release: rel,
        finalUrl: url, requestedUrl: url, pageKey: url.replace(/^https?:\/\//, '').replace(/\/$/, '') || '/', title: 'Demo', scannedAt: day, savedAt: day,
        engine: 'demo', standard: 'WCAG 2.1 A/AA', violations: vs, incomplete: [], durationMs: 0,
      });
    });
  });
  // Casi di test per tutte le release
  const statusPlan = { 'R1.0': [0.55, 0.25, 0.05], 'R1.1': [0.75, 0.12, 0.03], 'R1.2': [0.86, 0.05, 0.02] };
  const list = [];
  for (const rel of Object.keys(plan)) {
    const [pPass, pFail, pBlock] = statusPlan[rel];
    criteriaFor('2.1').forEach((c, i) => {
      const x = ((i * 37) % 100) / 100;
      const status = x < pPass ? 'pass' : x < pPass + pFail ? 'fail' : x < pPass + pFail + pBlock ? 'blocked' : 'not_run';
      const t = testcases.fromTemplate(c, { url: pages[i % 3], project: DEMO_PROJECT, release: rel });
      const when = new Date(base + (Object.keys(plan).indexOf(rel) * 14 + 5) * 86400000).toISOString();
      list.push({
        ...t, demo: true, status, severity: status === 'fail' && i % 4 === 0 ? 'critical' : t.severity,
        tester: status === 'not_run' ? '' : ['M. Rossi', 'L. Bianchi', 'A. Verdi'][i % 3],
        environment: status === 'not_run' ? '' : ['Chrome 130 + NVDA 2024.4 / Windows 11', 'Safari 17 + VoiceOver / macOS 14', 'Firefox 132 / Windows 11'][i % 3],
        executedAt: status === 'not_run' ? undefined : when,
        actual: status === 'fail' ? 'Comportamento non conforme rilevato (dato dimostrativo).' : status === 'pass' ? 'Conforme.' : '',
        evidence: [], history: [], createdAt: when, updatedAt: when,
      });
    });
  }
  await scans.putMany(demoScans);
  await testcases.bulkInsert(list);
  return { project: DEMO_PROJECT };
}

async function removeDemo() {
  await scans.removeWhere({ demo: true });
  await testcases.removeDemo();
}

module.exports = { scans, compute, projects, scanSummary, seedDemo, removeDemo, DEMO_PROJECT };
