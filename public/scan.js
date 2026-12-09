'use strict';

/* Vista "Scansione": avvio, report, grafici, casi di test della pagina, ticket, salvataggio. */
(() => {
  const { $, $$, esc, t, store } = App;
  const { PRINCIPLES, CRITERIA, criteriaFor, versionOf, understanding, levelsOf } = App.data;
  const IMPACTS = ['critical', 'serious', 'moderate', 'minor'];
  const PRINCIPLE_KEYS = ['perceivable', 'operable', 'understandable', 'robust'];
  const MAX_ELEMENTS = 25;

  const form = $('#scan-form');
  const input = $('#url');
  const btn = $('#scan-btn');
  const errorEl = $('#url-error');
  const statusEl = $('#status');
  const reportEl = $('#report');

  let report = null;
  let source = null; // { kind: 'archive'|'flow'|'matrix', label }
  let pageTests = [];
  let selectedTickets = new Set();
  let lastStatus = null;
  let lastError = null;
  let scanning = false;

  const ruleText = (r) => r.text[App.lang] || r.text.en;
  const critName = (c) => (CRITERIA[c] ? CRITERIA[c][App.lang].name : c);
  const principleOf = (r) => { const c = r.criteria.find((x) => CRITERIA[x]); return c ? CRITERIA[c].principle : null; };
  const principleName = (p) => (PRINCIPLES[p] ? `${PRINCIPLES[p].n}. ${PRINCIPLES[p][App.lang]}` : t('bestPractices'));
  const cmpCrit = (a, b) => { const pa = a.split('.').map(Number), pb = b.split('.').map(Number); return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2]; };
  const wcagLink = (c) => understanding(c);
  const ver = () => versionOf(report && report.standard);
  const lvls = () => levelsOf(report);
  const levelBoxes = () => $$('input[name="level"]');
  const isAAA = (r) => r.criteria.length > 0 && r.criteria.every((c) => CRITERIA[c] && CRITERIA[c].level === 'AAA');
  // Stessa pagina: host (senza www), percorso e parametri dell'URL (in qualsiasi ordine); il frammento # non conta.
  const pageId = (u) => {
    try {
      const x = new URL(u);
      const q = [...x.searchParams].sort(([a, b], [c, d]) => a.localeCompare(c) || b.localeCompare(d)).map(([k, v]) => `${k}=${v}`).join('&');
      return `${x.host.replace(/^www\./, '')}${x.pathname.replace(/\/+$/, '')}?${q}`;
    } catch { return String(u); }
  };
  const sameUrl = (a, b) => pageId(a) === pageId(b);
  // Progetto e release dei casi di test da collegare: quelli del report salvato, altrimenti gli ultimi usati.
  const testScope = () => (report && (report.project || report.release) ? { project: report.project || '', release: report.release || '' } : App.lastScope());

  function showError(code, detail) {
    if (!code) { lastError = null; errorEl.textContent = ''; errorEl.hidden = true; input.setAttribute('aria-invalid', 'false'); return; }
    lastError = { code, detail };
    errorEl.textContent = App.errorText(code, detail);
    errorEl.hidden = false;
    input.setAttribute('aria-invalid', 'true');
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    let url = input.value.trim();
    if (!url) { showError('empty_url'); input.focus(); return; }
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = 'https://' + url;
    try { new URL(url); } catch { showError('invalid_url'); input.focus(); return; }
    const levels = levelBoxes().filter((b) => b.checked).map((b) => b.value);
    if (!levels.length) { showError('no_levels'); levelBoxes()[0].focus(); return; }
    showError(null);
    scanning = true;
    btn.disabled = true;
    btn.textContent = t('scanning');
    reportEl.hidden = true;
    lastStatus = () => t('analyzing', url);
    statusEl.innerHTML = `<span class="spinner" aria-hidden="true"></span>${esc(lastStatus())}`;
    try {
      const data = await App.api('POST', '/api/scan', { url, bestPractices: $('#bp').checked, sourceTrace: $('#src-trace').checked,
        wcagVersion: $('#wcag-ver').value, documents: $('#scan-docs').checked, levels });
      load(data, null);
      const s = summary();
      lastStatus = () => t('done', s.rules, s.elements);
      statusEl.textContent = lastStatus();
      $('#report-title').focus();
    } catch (err) {
      statusEl.textContent = '';
      lastStatus = null;
      showError(err.code || 'generic', err.detail || err.message);
    } finally {
      scanning = false;
      btn.disabled = false;
      btn.textContent = t('scanBtn');
    }
  });

  /** Carica un report (da scansione, archivio, flusso o matrice) nella vista. */
  function load(data, src) {
    report = { incomplete: [], scannedAt: new Date().toISOString(), engine: '', standard: 'WCAG 2.1 A/AA', durationMs: 0, ...data };
    source = src;
    App.reportTraced = !!report.sourceTrace;
    selectedTickets = new Set(report.violations.map((r) => 'rule:' + r.id));
    pageTests = []; // i casi di test della pagina precedente non devono comparire nel nuovo report
    ticketEdits = new Map();
    pageTestsSeq++;
    store.set('wcag-last-report-contrast', report.violations.filter((v) => v.id === 'color-contrast').flatMap((v) => v.nodes.map((n) => ({ selector: n.selector, html: n.html, contrast: n.contrast }))).slice(0, 100));
    reportEl.hidden = false;
    selectTab('tab-issues', false);
    renderAll();
    loadPageTests();
  }

  let pageTestsSeq = 0;
  async function loadPageTests() {
    const seq = ++pageTestsSeq;
    const forReport = report;
    const scope = testScope();
    let list = [];
    try {
      const all = await App.api('GET', '/api/testcases?' + new URLSearchParams({ project: scope.project, release: scope.release }));
      list = all.filter((tc) => tc.url && sameUrl(tc.url, forReport.finalUrl) &&
        (tc.project || '') === (scope.project || '') && (tc.release || '') === (scope.release || ''));
    } catch { list = []; }
    // Nel frattempo è stato aperto un altro report: questa risposta non vale più.
    if (seq !== pageTestsSeq || forReport !== report) return;
    pageTests = list;
    for (const tc of pageTests) if (tc.status === 'fail') selectedTickets.add('tc:' + tc.id);
    renderPageTests();
    renderTickets();
    renderDocs();
    App.reportHooks.forEach((fn) => { try { fn(report); } catch (e) { console.error(e); } });
  }


  function summary() {
    const perImpact = { critical: 0, serious: 0, moderate: 0, minor: 0 };
    const perPrinciple = { perceivable: 0, operable: 0, understandable: 0, robust: 0 };
    const crit = new Set();
    let elements = 0;
    for (const r of report.violations) {
      perImpact[r.impact] += r.nodes.length;
      elements += r.nodes.length;
      r.criteria.forEach((c) => crit.add(c));
      const p = principleOf(r);
      if (p) perPrinciple[p] += r.nodes.length;
    }
    return { rules: report.violations.length, elements, perImpact, perPrinciple, criteria: crit.size, incomplete: report.incomplete.length };
  }

  function envLabel(env) {
    if (!env) return '';
    const parts = [env.engine || 'chromium', t('dev_' + (env.device || 'desktop'))];
    if (env.zoom && env.zoom !== 1) parts.push(`zoom ${env.zoom * 100}%`);
    if (env.orientation) parts.push(t('var_' + env.orientation));
    if (env.colorScheme === 'dark') parts.push(t('var_dark'));
    if (env.forcedColors === 'active') parts.push(t('var_forcedColors'));
    if (env.reducedMotion === 'reduce') parts.push(t('var_reducedMotion'));
    return parts.join(' · ');
  }

  function renderAll() {
    if (!report) return;
    const r = report;
    const s = summary();
    $('#report-source').hidden = !source;
    if (source) $('#report-source').textContent = source.label;
    $('#report-meta').innerHTML =
      `<strong>${esc(r.title || t('untitled'))}</strong><br>` +
      `<a href="${esc(r.finalUrl)}" rel="noopener noreferrer" target="_blank">${esc(r.finalUrl)}</a><br>` +
      `${esc(App.fmtDate(r.scannedAt))} · ${esc(r.standard)} · ${esc(r.engine)}${r.durationMs ? ` · ${(r.durationMs / 1000).toFixed(1)} s` : ''}` +
      (r.env ? `<br>${esc(t('environment'))}: ${esc(envLabel(r.env))}` : '') +
      `<br><span class="coverage">${esc(t('coverage'))}: ${esc(coverageLine(r))}</span>`;
    const cards = [
      { cls: s.rules ? '' : 'ok', n: s.rules, l: t('sumRules') },
      { cls: '', n: s.criteria, l: t('sumCriteria') },
      ...IMPACTS.map((k) => ({ cls: k, n: s.perImpact[k], l: t('sumElements', t('imp_' + k)) })),
      { cls: '', n: s.incomplete, l: t('sumIncomplete') },
    ];
    $('#summary').innerHTML = cards.map((c) => `<div class="card ${c.cls}"><span class="n">${c.n}</span><span class="l">${esc(c.l)}</span></div>`).join('');
    $('#page-shot').src = r.pageScreenshot && /^[A-Za-z0-9+/]+=*$/.test(r.pageScreenshot) ? `data:image/jpeg;base64,${r.pageScreenshot}` : '';
    $('#page-shot').alt = t('pageShotAlt');
    $('#pill-issues').textContent = s.rules;
    $('#btn-save').hidden = !!(source && source.kind === 'archive');
    renderBarChart();
    renderPieChart(s);
    renderIssues();
    renderPageTests();
    renderTickets();
    renderDocs();
    App.reportHooks.forEach((fn) => { try { fn(report); } catch (e) { console.error(e); } });
  }

  // --- Copertura effettiva ---------------------------------------------------------------------
  const fileOf = (u) => { try { return decodeURIComponent(new URL(u).pathname.split('/').pop()) || u; } catch { return u; } };
  // Che cosa è stato davvero verificato di un documento collegato
  function docCoverage(d) {
    if (!d) return '';
    if (d.status === 'ok') {
      const meta = d.unchecked && (d.unchecked.includes('lang') || d.unchecked.includes('title')) ? ' · ' + t('covEncrypted') : '';
      return docTextCoverage(d) + meta;
    }
    if (d.status === 'error') return d.httpStatus ? t('covHttp', d.httpStatus) : t('covNot', t('docStatus_error_' + (d.error || 'download')));
    return t('covNot', t('docStatus_' + d.status));
  }
  function docTextCoverage(d) {
    if (d.pages && d.pagesChecked && d.pagesChecked < d.pages) return t('covPartial', d.pagesChecked, d.pages) + (d.unreadablePages ? ', ' + t('covUnreadable', d.unreadablePages) : '');
    if (d.unreadablePages) return t('covUnreadablePages', d.unreadablePages, d.pages || d.unreadablePages);
    if (d.textComplete === false) return t('covTextUnknown');
    return d.pages ? t('covFull', d.pages) : t('docStatus_ok');
  }
  // Riga di copertura della scansione (report, PDF, CSV, ticket)
  function coverageLine(r = report) {
    const p = r.profile;
    const parts = [];
    if (p) {
      parts.push(`WCAG ${p.version} ${p.levels.join('/')}`);
      if (Array.isArray(p.rules)) parts.push(t('covRules', p.rules.length));
      parts.push(t('covBp', p.bestPractices ? t('yes') : t('no')));
    } else parts.push(r.standard, t('covLegacy'));
    const docs = r.documents || [];
    if (docs.length) {
      const ok = docs.filter((d) => d.status === 'ok');
      const gaps = docs.filter((d) => d.status !== 'ok' || (d.unchecked && d.unchecked.length) || d.unreadablePages || d.textComplete === false || (d.pages && d.pagesChecked && d.pagesChecked < d.pages));
      parts.push(t('covDocs', ok.length, docs.length) + (gaps.length ? ` (${gaps.slice(0, 6).map((d) => `${fileOf(d.url)}: ${docCoverage(d)}`).join('; ')}${gaps.length > 6 ? '…' : ''})` : ''));
    } else parts.push(p && p.documents ? t('covNoDocsFound') : t('covNoDocs'));
    return parts.join(' · ');
  }
  App.docCoverage = docCoverage;
  App.coverageLine = coverageLine;
  // Copertura del documento a cui si riferisce un elemento (regole sui documenti collegati)
  const nodeCoverage = (n) => (n && n.detail && n.detail.url ? docCoverage((report.documents || []).find((d) => d.url === n.detail.url)) : '');

  // --- Documenti collegati ----------------------------------------------------------------------
  function renderDocs() {
    const docs = report.documents || [];
    $('#docs-box').hidden = !docs.length;
    if (!docs.length) return;
    const yn = (v, okWhenTrue = true) => (v === undefined || v === null ? '<span class="muted">—</span>' : (v === okWhenTrue ? `<span class="good-text">${esc(t('yes'))}</span>` : `<span class="bad-text">${esc(t('no'))}</span>`));
    const name = (u) => { try { return decodeURIComponent(new URL(u).pathname.split('/').pop()) || u; } catch { return u; } };
    const okN = docs.filter((d) => d.status === 'ok').length;
    $('#docs-body').innerHTML = `<p class="hint">${esc(t('docsSummary', docs.length, okN))}</p>
      <div class="table-wrap"><table class="data">
        <caption class="sr">${esc(t('docsTitle'))}</caption>
        <thead><tr><th scope="col">${esc(t('docName'))}</th><th scope="col">${esc(t('docPages'))}</th><th scope="col">${esc(t('docTagged'))}</th><th scope="col">${esc(t('docLang'))}</th><th scope="col">${esc(t('docTitleCol'))}</th><th scope="col">${esc(t('docText'))}</th><th scope="col">${esc(t('docCoverage'))}</th></tr></thead>
        <tbody>${docs.map((d) => `<tr>
          <th scope="row"><a href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">${esc(name(d.url))}</a> <span class="muted small">${esc(d.type.toUpperCase())}${d.size ? ' · ' + (d.size < 1048576 ? Math.max(1, Math.round(d.size / 1024)) + ' KB' : (d.size / 1048576).toFixed(1) + ' MB') : ''}</span></th>
          <td>${d.pages ? esc(d.pages) : '—'}</td>
          <td>${d.status === 'ok' ? yn(d.tagged) : '—'}</td>
          <td>${d.status === 'ok' && !d.encrypted ? (d.lang ? `<code>${esc(d.lang)}</code>` : yn(false)) : '—'}</td>
          <td>${d.status === 'ok' && !d.encrypted ? (d.title ? esc(d.title) : yn(false)) : '—'}</td>
          <td>${d.status === 'ok' ? (d.imageOnly ? `<span class="bad-text">${esc(t('docImageOnly'))}</span>` : yn(d.hasText)) + (!d.imageOnly && d.pagesNoText && d.pagesNoText.length ? ` <span class="muted small">${esc(t('docPagesNoText', d.pagesNoText.slice(0, 12).join(', ') + (d.pagesNoText.length > 12 ? '…' : '')))}</span>` : '') : '—'}</td>
          <td>${esc(docCoverage(d))}</td>
        </tr>`).join('')}</tbody></table></div>`;
  }

  // --- Grafici ---------------------------------------------------------------------------
  function renderBarChart() {
    const el = $('#bar-chart');
    const top = [...report.violations].sort((a, b) => b.nodes.length - a.nodes.length).slice(0, 10);
    if (!top.length) { el.innerHTML = `<p class="chart-empty">${esc(t('noData'))}</p>`; return; }
    const max = Math.max(...top.map((r) => r.nodes.length));
    el.innerHTML = `<table class="bar-table" aria-label="${esc(t('barAria', top.length))}">
      <thead class="sr"><tr><th scope="col">${esc(t('chartRule'))}</th><th scope="col">${esc(t('chartElements'))}</th></tr></thead>
      <tbody>${top.map((r) => `<tr title="${esc(ruleText(r).title)} – ${esc(t('imp_' + r.impact))}">
          <th scope="row"><span class="bar-label">${esc(ruleText(r).title)}</span>
            <span class="bar-meta">${esc(r.criteria.join(', ') || t('bestPractice'))} · ${esc(t('imp_' + r.impact))}</span></th>
          <td><span class="bar-track"><span class="bar" style="width:${Math.max(2, (r.nodes.length / max) * 100)}%"></span></span><span class="bar-val">${r.nodes.length}</span></td>
        </tr>`).join('')}</tbody></table>`;
  }

  function renderPieChart(s) {
    App.renderDonut($('#pie-chart'), PRINCIPLE_KEYS.map((k, i) => ({ label: principleName(k), value: s.perPrinciple[k], slot: i + 1 })),
      { aria: t('pieAria'), unit: t('chartElements'), head: t('principle') });
  }

  // --- Problemi ---------------------------------------------------------------------------
  function renderIssues() {
    const resultsEl = $('#results');
    const groupBy = $('input[name="group"]:checked').value;
    const showInc = $('#show-incomplete').checked;
    const imps = new Set($$('input[name="imp"]:checked').map((i) => i.value));
    const items = [...report.violations, ...(showInc ? report.incomplete : [])].filter((i) => imps.has(i.impact));
    if (!items.length) {
      resultsEl.innerHTML = `<p class="empty">${esc(report.violations.length ? t('noMatch') : t('noIssues'))}</p>`;
      return;
    }
    const groups = new Map();
    const add = (key, item) => { if (!groups.has(key)) groups.set(key, []); groups.get(key).push(item); };
    for (const i of items) {
      if (groupBy === 'impact') add(i.impact, i);
      else if (groupBy === 'principle') add(principleOf(i) || 'bp', i);
      else (i.criteria.length ? i.criteria : ['bp']).forEach((c) => add(c, i));
    }
    let keys = [...groups.keys()];
    if (groupBy === 'impact') keys = IMPACTS.filter((k) => groups.has(k));
    else if (groupBy === 'principle') keys = [...PRINCIPLE_KEYS, 'bp'].filter((k) => groups.has(k));
    else keys.sort((a, b) => (a === 'bp' ? 1 : b === 'bp' ? -1 : cmpCrit(a, b)));

    resultsEl.innerHTML = keys.map((k, gi) => {
      let head = '', sub = '';
      if (k === 'bp') head = `<span>${esc(t('bestPractices'))}</span>`;
      else if (groupBy === 'impact') { head = `<span>${esc(t('imp_' + k))}</span>`; sub = esc(t('impDesc_' + k)); }
      else if (groupBy === 'principle') head = `<span>${esc(principleName(k))}</span>`;
      else {
        const c = CRITERIA[k];
        head = `<span>${esc(k)}</span> <span>${esc(critName(k))}</span>${c ? ` <span class="level">${esc(t('level'))} ${c.level}</span>` : ''}`;
        if (c) sub = `${esc(t('principle'))}: ${esc(principleName(c.principle))} · <a href="${wcagLink(k)}" target="_blank" rel="noopener noreferrer">${esc(t('readCriterion'))}</a>`;
      }
      return `<section class="group" aria-labelledby="g-${gi}">
        <h3 class="group-title" id="g-${gi}">${head}</h3>
        ${sub ? `<p class="group-sub">${sub}</p>` : ''}
        ${groups.get(k).map(renderIssue).join('')}
      </section>`;
    }).join('');
  }

  function renderIssue(i) {
    const manualItem = i.kind === 'incomplete';
    const n = i.nodes.length;
    const tx = ruleText(i);
    const els = i.nodes.slice(0, MAX_ELEMENTS).map((el, ni) => `
      <li class="el ${el.screenshot ? 'has-shot' : ''}">
        <div>
          <div class="sel"><strong>${esc(t('element'))}:</strong> ${esc(el.selector)}</div>
          ${el.source && Inspector.sourceLabel(el.source) ? `<div class="sel src-line"><strong>${esc(t('srcFile'))}:</strong> <code>${esc(Inspector.sourceLabel(el.source))}</code>${el.source.component && el.source.file ? ` · ${esc(el.source.component)}` : ''}</div>` : ''}
          <pre><code>${esc(el.html)}</code></pre>
          ${el.summary && el.summary[App.lang] ? `<p class="why">${esc(el.summary[App.lang])}</p>` : ''}
          <details class="ins-toggle" data-rule="${esc(i.kind)}:${esc(i.id)}" data-node="${ni}">
            <summary>${esc(t('codeInspector'))} – ${esc(t('beforeAfter'))}</summary>
            <div class="ins-slot"></div>
          </details>
        </div>
        ${el.screenshot && /^[A-Za-z0-9+/]+=*$/.test(el.screenshot) ? `<img src="data:image/jpeg;base64,${el.screenshot}" alt="${esc(t('elementShotAlt'))}" loading="lazy">` : ''}
      </li>`).join('');
    return `<details class="issue ${esc(i.impact)} ${manualItem ? 'incomplete' : ''}">
      <summary>
        <span class="issue-title">${esc(tx.title)}</span>
        <span class="issue-badges">
          ${isAAA(i) ? `<span class="badge aaa">${esc(t('aaaBadge'))}</span>` : ''}
          ${i.custom ? `<span class="badge dyn">${esc(t('dynamicCheck'))}</span>` : ''}
          ${manualItem ? `<span class="badge manual">${esc(t('toVerify'))}</span>` : ''}
          <span class="badge ${esc(i.impact)}">${esc(t('imp_' + i.impact))}</span>
          <span class="count">${esc(t('elements', n))}</span>
        </span>
      </summary>
      <div class="issue-body">
        <p>${esc(tx.description)}</p>
        <div class="fix"><strong>${esc(t('howToFix'))}</strong>${esc(Inspector.fixText(i))}</div>
        <p class="tags">${esc(t('rule'))}: <code>${esc(i.id)}</code>
          ${i.criteria.length ? ` · ${esc(t('wcagCriteria'))}: ${i.criteria.map(esc).join(', ')}` : ` · ${esc(t('bestPractice'))}`}
          · <a href="${esc(i.helpUrl)}" target="_blank" rel="noopener noreferrer">${esc(t('learnMore'))}</a></p>
        ${manualItem ? '' : `<p><button type="button" class="secondary" data-ticket="rule:${esc(i.id)}">${esc(t('createTicket'))}</button></p>`}
        <ul class="el-list">${els}</ul>
        ${n > MAX_ELEMENTS ? `<p class="more">${esc(t('more', n - MAX_ELEMENTS))}</p>` : ''}
      </div>
    </details>`;
  }

  // Code Inspector caricato all'apertura
  $('#results').addEventListener('toggle', (e) => {
    const d = e.target;
    if (!d.classList || !d.classList.contains('ins-toggle') || !d.open) return;
    const [kind, id] = d.dataset.rule.split(/:(.+)/);
    const rule = (kind === 'violation' ? report.violations : report.incomplete).find((r) => r.id === id);
    const node = rule && rule.nodes[Number(d.dataset.node)];
    if (node) d.querySelector('.ins-slot').innerHTML = Inspector.render(rule, node);
  }, true);

  $$('input[name="group"], input[name="imp"], #show-incomplete').forEach((el) => el.addEventListener('change', renderIssues));

  // --- Casi di test della pagina -----------------------------------------------------
  function autoResult(c) {
    const v = report.violations.filter((r) => r.criteria.includes(c));
    const inc = report.incomplete.filter((r) => r.criteria.includes(c));
    if (v.length) return { cls: 'auto-fail', text: t('autoFound', v.length) };
    if (inc.length) return { cls: 'auto-warn', text: t('autoIncomplete', inc.length) };
    return { cls: 'auto-none', text: t('autoNone') };
  }

  function renderPageTests() {
    if (!report) return;
    const box = $('#page-tests');
    const done = pageTests.filter((tc) => tc.status !== 'not_run').length;
    $('#pill-manual').textContent = pageTests.length ? `${done}/${pageTests.length}` : '0';
    const crits = criteriaFor(ver(), lvls());
    box.innerHTML = `
      <div class="toolbar">
        <button type="button" id="pt-generate" class="ro-hide">${esc(t(pageTests.length ? 'ptGenerateMissing' : 'ptGenerate'))}</button>
        <a class="button secondary" href="#/tests">${esc(t('ptOpenAll'))}</a>
      </div>
      <p class="hint">${esc(t('ptScope', testScope().project, testScope().release))}</p>
      <div class="table-wrap"><table class="data">
        <caption class="sr">${esc(t('ptCaption'))}</caption>
        <thead><tr><th scope="col">${esc(t('criterion'))}</th><th scope="col">${esc(t('coverage'))}</th><th scope="col">${esc(t('autoResult'))}</th><th scope="col">${esc(t('testCase'))}</th></tr></thead>
        <tbody>${crits.map((c) => {
          const cr = CRITERIA[c];
          const ar = autoResult(c);
          const tcs = pageTests.filter((x) => x.criterion === c);
          return `<tr>
            <th scope="row"><span class="muted">${c}</span> ${esc(cr[App.lang].name)} <span class="level">${cr.level}</span>
              <details class="how-inline"><summary>${esc(t('howToCheck'))}</summary><p>${esc(cr[App.lang].check)}</p></details></th>
            <td>${App.badge(cr.auto === 'manual' ? 'manual' : 'partial', t('coverage_' + cr.auto))}</td>
            <td class="${ar.cls}">${esc(ar.text)}</td>
            <td>${tcs.length ? tcs.map((x) => `<a href="#/tests/${esc(x.id)}">${esc(x.id)}</a> ${App.statusBadge(x.status)}`).join('<br>') : `<span class="muted">—</span>`}</td>
          </tr>`;
        }).join('')}</tbody></table></div>`;
    $('#pt-generate').addEventListener('click', generatePageTests);
  }

  async function generatePageTests() {
    const v = await App.formDialog({ title: t('ptGenerate'), fields: [...App.scopeFields(testScope()), {
      name: 'which', label: t('ptWhich'), type: 'select', value: 'all',
      options: [{ value: 'all', label: t('ptAll') }, { value: 'manual', label: t('ptManualOnly') }, { value: 'failing', label: t('ptFailing') }],
    }], submitLabel: t('generate') });
    if (!v) return;
    App.saveScope(v);
    let criteria = criteriaFor(ver(), lvls());
    if (v.which === 'manual') criteria = criteria.filter((c) => CRITERIA[c].auto === 'manual');
    if (v.which === 'failing') criteria = [...new Set(report.violations.flatMap((r) => r.criteria))].filter((c) => CRITERIA[c]);
    if (!criteria.length) { App.toast(t('ptNoneFailing')); return; }
    try {
      const created = await App.api('POST', '/api/testcases/generate', { url: report.finalUrl, project: v.project, release: v.release, criteria, lang: App.lang });
      App.toast(t('tcCreated', created.length));
      App.loadProjects();
      loadPageTests();
    } catch (err) { App.toast(err.message, 'error'); }
  }

  // --- Ticket ------------------------------------------------------------------------------
  // Modifiche fatte nell'anteprima: valgono anche per gli export multipli e i link GitHub.
  let ticketEdits = new Map();
  function ticketFor(key) {
    const tk = buildTicket(key);
    const ed = tk && ticketEdits.get(key);
    return ed ? { ...tk, ...ed, edited: true } : tk;
  }
  function buildTicket(key) {
    const [kind, id] = key.split(/:(.+)/);
    const scanLine = `${t('tScan')}: ${App.fmtDate(report.scannedAt)} · ${report.engine}\n${t('coverage')}: ${coverageLine()}`;
    if (kind === 'rule') {
      const r = report.violations.find((x) => x.id === id);
      if (!r) return null;
      const tx = ruleText(r);
      const shown = r.nodes.slice(0, 10);
      const more = r.nodes.length > 10 ? t('tMore', r.nodes.length - 10) : '';
      const block = (code) => '```html\n' + code.trim() + '\n```';
      // 1. Codice in cui si trova il problema (snippet dell'elemento)
      const srcLine = (src) => {
        const label = Inspector.sourceLabel(src);
        if (!label) return null;
        const link = Inspector.sourceLink(src);
        const comp = src.component && src.file ? ` (${t('srcComponent')} ${src.component})` : '';
        return `${t('tSourceFile')}: ${link ? `[\`${label}\`](${link})` : `\`${label}\``}${comp}`;
      };
      const code = shown.map((n, i) => [
        `**${i + 1}.** ${t('tSelector')}: \`${n.selector}\`${n.inspect && n.inspect.xpath ? ` · XPath: \`${n.inspect.xpath}\`` : ''}`,
        srcLine(n.source),
        block(n.html),
      ].filter(Boolean).join('\n')).join('\n\n');
      // 2. Regola WCAG violata
      const rule = [
        ...(r.criteria.length ? r.criteria.map((c) => `- WCAG ${ver()} **${c} ${critName(c)}** (${t('level')} ${CRITERIA[c] ? CRITERIA[c].level : ''}) – ${wcagLink(c)}`) : [`- ${t('bestPractice')}`]),
        `- ${t('tAxeRule')}: \`${r.id}\` – ${r.helpUrl}`,
      ].join('\n');
      // 3. Risultato atteso: cosa deve succedere + codice corretto proposto
      const fixes = shown.map((n) => Inspector.generateFix(r, n)).filter(Boolean);
      const expected = [Inspector.fixText(r), fixes.length ? `\n${t('tProposedCode')}:\n${block(fixes[0])}` : ''].join('\n');
      // 4. Risultato attuale: cosa rileva lo strumento su ciascun elemento
      const actual = shown.map((n, i) => {
        // Elenco dei controlli falliti, senza le intestazioni "Correggi uno/tutti dei seguenti:"
        const checks = (n.summary && n.summary[App.lang] || '').split('\n').map((x) => x.trim()).filter((x) => x && !/:$/.test(x));
        return `${i + 1}. \`${n.selector}\`\n` + (checks.length ? checks : [tx.title]).map((c) => `   - ${c}`).join('\n');
      }).join('\n');
      const body = [
        `### ${t('tProblem')}`, tx.description, '',
        `- **${t('tPage')}:** ${report.finalUrl}`,
        `- **${t('tSeverity')}:** ${t('imp_' + r.impact)}`,
        `- **${t('tElementsN')}:** ${r.nodes.length}`,
        report.env ? `- **${t('environment')}:** ${envLabel(report.env)}` : null, '',
        `### ${t('tCode')}`, code, more, '',
        `### ${t('tRule')}`, rule, '',
        `### ${t('tExpected')}`, expected, '',
        `### ${t('tActual')}`, actual, more, '',
        `_${scanLine}_`,
      ].filter((x) => x !== null).join('\n');
      return { key, summary: t('tTitle', r.criteria[0], tx.title, r.nodes.length), body, impact: r.impact, priority: t('prio_' + r.impact), labels: r.criteria.length ? ['accessibility', 'wcag', 'wcag-' + r.criteria[0]] : ['accessibility', 'best-practice'] };
    }
    const tc = pageTests.find((x) => x.id === id);
    if (!tc) return null;
    const cr = CRITERIA[tc.criterion];
    const body = [
      `### ${t('tProblem')}`, tc.title, '',
      `- **${t('tPage')}:** ${tc.url || '—'}`,
      `- **${t('testCase')}:** ${tc.id}`,
      tc.environment ? `- **${t('environment')}:** ${tc.environment}` : null,
      tc.tester ? `- **${t('tester')}:** ${tc.tester} · ${App.fmtDate(tc.executedAt)}` : null, '',
      `**${t('tcPreconditions')}:** ${tc.preconditions || '—'}`, '',
      `**${t('tcSteps')}:**`, ...(tc.steps || []).map((s, i) => `${i + 1}. ${s}`), '',
      `### ${t('tCode')}`, tc.notes && /[<>]/.test(tc.notes) ? '```html\n' + tc.notes.trim() + '\n```' : t('tCodeManual'), '',
      `### ${t('tRule')}`, cr ? `- WCAG ${ver()} **${tc.criterion} ${cr[App.lang].name}** (${t('level')} ${cr.level}) – ${wcagLink(tc.criterion)}` : tc.criterion, '',
      `### ${t('tExpected')}`, tc.expected || '—', '',
      `### ${t('tActual')}`, tc.actual || '—',
    ].filter((x) => x !== null).join('\n');
    const impact = tc.severity || 'moderate';
    return { key, summary: t('tManualTitle', tc.criterion, tc.title), body, impact, priority: t('prio_' + impact), labels: ['accessibility', 'wcag', 'wcag-' + tc.criterion, 'manual-test'] };
  }

  const allTicketKeys = () => [...report.violations.map((r) => 'rule:' + r.id), ...pageTests.filter((x) => x.status === 'fail').map((x) => 'tc:' + x.id)];

  function ghUrl(tk) {
    const repo = ($('#gh-repo').value || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/+$/, '');
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
    const body = tk.body.length > 6000 ? tk.body.slice(0, 6000) + '\n…' : tk.body;
    return `https://github.com/${repo}/issues/new?` + new URLSearchParams({ title: tk.summary, body, labels: tk.labels.join(',') });
  }

  function renderTickets() {
    if (!report) return;
    const keys = allTicketKeys();
    [...selectedTickets].forEach((k) => { if (!keys.includes(k)) selectedTickets.delete(k); });
    $('#pill-tickets').textContent = selectedTickets.size;
    $('#tk-count').textContent = keys.length ? t('ticketsSelected', selectedTickets.size, keys.length) : '';
    const list = $('#ticket-list');
    if (!keys.length) { list.innerHTML = `<li class="empty">${esc(t('noTickets'))}</li>`; return; }
    list.innerHTML = keys.map((k, i) => {
      const tk = ticketFor(k);
      if (!tk) return '';
      const gh = ghUrl(tk);
      return `<li class="ticket">
        <input type="checkbox" id="tk-${i}" data-tk="${esc(k)}" ${selectedTickets.has(k) ? 'checked' : ''}>
        <label for="tk-${i}" class="ticket-sum">${esc(tk.summary)}
          <span class="ticket-meta"><span class="badge ${tk.impact}">${esc(t('priority'))}: ${esc(tk.priority)}</span> ${esc(tk.labels.join(' · '))}</span></label>
        <span class="ticket-actions">
          <button type="button" class="secondary" data-ticket="${esc(k)}">${esc(t('preview_'))}</button>
          ${gh ? `<a class="button secondary" href="${esc(gh)}" target="_blank" rel="noopener noreferrer">${esc(t('openGhShort'))}<span class="sr"> – ${esc(tk.summary)}</span></a>` : ''}
        </span>
      </li>`;
    }).join('');
  }

  $('#ticket-list').addEventListener('change', (e) => {
    const k = e.target.dataset.tk;
    if (!k) return;
    if (e.target.checked) selectedTickets.add(k); else selectedTickets.delete(k);
    $('#pill-tickets').textContent = selectedTickets.size;
    $('#tk-count').textContent = t('ticketsSelected', selectedTickets.size, allTicketKeys().length);
  });
  $('#tk-all').addEventListener('click', () => { allTicketKeys().forEach((k) => selectedTickets.add(k)); renderTickets(); });
  $('#tk-none').addEventListener('click', () => { selectedTickets.clear(); renderTickets(); });
  $('#src-base').value = store.get('wcag-src-base', '');
  $('#src-base').addEventListener('change', () => { store.set('wcag-src-base', $('#src-base').value.trim()); renderTickets(); });
  $('#gh-repo').value = store.get('wcag-gh-repo', '');
  $('#gh-repo').addEventListener('change', () => { store.set('wcag-gh-repo', $('#gh-repo').value.trim()); renderTickets(); });

  const dlg = $('#ticket-dialog');
  let dlgTicket = null, dlgOpener = null;
  $('#view-scan').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ticket]');
    if (!b) return;
    const tk = ticketFor(b.dataset.ticket);
    if (!tk) return;
    dlgTicket = tk;
    dlgOpener = b;
    $('#td-summary').value = tk.summary;
    $('#td-body').value = tk.body;
    $('#td-meta').innerHTML = `<span class="badge ${tk.impact}">${esc(t('priority'))}: ${esc(tk.priority)}</span> <span>${esc(t('labels'))}: ${esc(tk.labels.join(', '))}</span>`;
    $('#td-status').textContent = '';
    updateDialogGh();
    dlg.showModal();
  });
  function updateDialogGh() {
    if (!dlgTicket) return;
    const gh = ghUrl({ ...dlgTicket, summary: $('#td-summary').value, body: $('#td-body').value });
    $('#td-gh').hidden = !gh;
    if (gh) $('#td-gh').href = gh;
  }
  const saveDialogEdit = () => {
    if (!dlgTicket) return;
    const orig = buildTicket(dlgTicket.key);
    const summary = $('#td-summary').value, body = $('#td-body').value;
    if (orig && summary === orig.summary && body === orig.body) ticketEdits.delete(dlgTicket.key);
    else ticketEdits.set(dlgTicket.key, { summary, body });
    updateDialogGh();
  };
  $('#td-summary').addEventListener('input', saveDialogEdit);
  $('#td-body').addEventListener('input', saveDialogEdit);
  dlg.addEventListener('close', () => {
    renderTickets(); // il titolo modificato compare anche nell'elenco
    const k = dlgTicket && dlgTicket.key;
    const again = k && $(`#ticket-list [data-ticket="${CSS.escape(k)}"]`);
    if (again) again.focus(); else if (dlgOpener && document.contains(dlgOpener)) dlgOpener.focus();
  });
  $('#td-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(`${$('#td-summary').value}\n\n${$('#td-body').value}`); $('#td-status').textContent = t('copied'); }
    catch { $('#td-body').select(); document.execCommand('copy'); $('#td-status').textContent = t('copied'); }
  });
  $('#td-md').addEventListener('click', () => App.download(`ticket-${dlgTicket.key.replace(/[^\w.-]+/g, '-')}.md`, `# ${$('#td-summary').value}\n\n${$('#td-body').value}\n`, 'text/markdown'));

  const selectedTicketObjs = () => allTicketKeys().filter((k) => selectedTickets.has(k)).map(ticketFor).filter(Boolean);
  $('#tk-jira').addEventListener('click', () => {
    const tks = selectedTicketObjs();
    if (!tks.length) return;
    const maxL = Math.max(...tks.map((x) => x.labels.length));
    const head = ['Summary', 'Issue Type', 'Priority', ...Array(maxL).fill('Labels'), 'Description'];
    const rows = tks.map((x) => [x.summary, 'Bug', x.priority, ...Array.from({ length: maxL }, (_, i) => x.labels[i] || ''), x.body]);
    App.download(baseName() + '-jira.csv', App.toCsv([head, ...rows], ','), 'text/csv;charset=utf-8', false);
  });
  $('#tk-md').addEventListener('click', () => {
    const tks = selectedTicketObjs();
    if (tks.length) App.download(baseName() + '-tickets.md', tks.map((x) => `## ${x.summary}\n\n**${t('priority')}:** ${x.priority} · **${t('labels')}:** ${x.labels.join(', ')}\n\n${x.body}\n`).join('\n---\n\n'), 'text/markdown');
  });
  $('#tk-json').addEventListener('click', () => {
    const tks = selectedTicketObjs();
    if (tks.length) App.download(baseName() + '-tickets.json', JSON.stringify(tks.map(({ summary, body, priority, labels }) => ({ title: summary, body, priority, labels })), null, 2), 'application/json');
  });

  // --- Schede --------------------------------------------------------------------------------
  const tabs = $$('#view-scan [role="tab"]');
  function selectTab(id, focus = true) {
    tabs.forEach((tb) => {
      const on = tb.id === id;
      tb.setAttribute('aria-selected', String(on));
      tb.tabIndex = on ? 0 : -1;
      document.getElementById(tb.getAttribute('aria-controls')).hidden = !on;
      if (on && focus) tb.focus();
    });
  }
  tabs.forEach((tb, i) => {
    tb.addEventListener('click', () => selectTab(tb.id));
    tb.addEventListener('keydown', (e) => {
      const map = { ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i - 1 + tabs.length) % tabs.length, Home: 0, End: tabs.length - 1 };
      if (e.key in map) { e.preventDefault(); selectTab(tabs[map[e.key]].id); }
    });
  });

  // --- Salvataggio ed export --------------------------------------------------------------------
  const baseName = () => 'wcag-report-' + (() => { try { return new URL(report.finalUrl).hostname; } catch { return 'pagina'; } })() + '-' + String(report.scannedAt).slice(0, 10);

  $('#btn-save').addEventListener('click', async () => {
    const v = await App.formDialog({
      title: t('saveScan'),
      fields: [{ name: 'name', label: t('scanName'), value: `${report.title || report.finalUrl} – ${App.fmtDate(report.scannedAt)}`, required: true },
        ...App.scopeFields(testScope()), { name: 'notes', label: t('notes'), type: 'textarea', hint: t('notesHint') }],
    });
    if (!v) return;
    App.saveScope(v);
    try {
      const saved = await App.api('POST', '/api/scans', { report, ...v });
      source = { kind: 'archive', id: saved.id, label: t('savedAs', saved.name) };
      // Il report in memoria prende progetto e release del salvataggio: i casi di test
      // e i ticket della vista corrente devono essere quelli della nuova release.
      report.id = saved.id; report.name = saved.name;
      report.project = saved.project || ''; report.release = saved.release || '';
      pageTests = [];
      [...selectedTickets].forEach((k) => { if (k.startsWith('tc:')) selectedTickets.delete(k); });
      renderAll();
      await loadPageTests();
      App.toast(t('scanSaved'));
      App.loadProjects();
    } catch (err) { App.toast(err.message, 'error'); }
  });

  $('#btn-json').addEventListener('click', () => {
    const clean = JSON.parse(JSON.stringify(report, (k, v) => (k === 'screenshot' || k === 'pageScreenshot' ? undefined : v)));
    clean.testCases = pageTests;
    App.download(baseName() + '.json', JSON.stringify(clean, null, 2), 'application/json');
  });
  $('#btn-csv').addEventListener('click', () => {
    const rows = [[...t('csvHead2'), t('srcFile'), t('srcComponents'), t('level'), t('coverage')]];
    for (const i of [...report.violations, ...report.incomplete]) {
      for (const el of i.nodes) {
        const p = principleOf(i);
        rows.push([i.kind === 'violation' ? t('csvViolation') : t('csvIncomplete'), t('imp_' + i.impact), p ? PRINCIPLES[p][App.lang] : '', i.criteria.join(' '), i.id,
          ruleText(i).title, el.selector, el.inspect ? el.inspect.xpath : '', el.inspect ? el.inspect.accName : '', el.html.replace(/\s+/g, ' '),
          (el.summary && el.summary[App.lang] || '').replace(/\s+/g, ' '), Inspector.fixText(i), (Inspector.generateFix(i, el) || '').replace(/\s+/g, ' '),
          Inspector.sourceLabel(el.source), el.source && el.source.components ? el.source.components.slice().reverse().join(' > ') : '',
          [...new Set(i.criteria.map((c) => (CRITERIA[c] ? CRITERIA[c].level : '')).filter(Boolean))].join(' '), nodeCoverage(el) || coverageLine()]);
      }
    }
    App.download(baseName() + '.csv', App.toCsv(rows), 'text/csv;charset=utf-8');
  });

  $('#btn-print').addEventListener('click', () => window.print());

  // PDF scaricato direttamente: copia del report (tutte le sezioni aperte) con il foglio di stile,
  // trasformata in PDF dal server.
  let cssText = null;
  const asText = (txt) => Object.assign(document.createElement('span'), { textContent: txt || '' });
  async function reportHtml() {
    if (cssText === null) cssText = await fetch('style.css').then((r) => r.text()).catch(() => '');
    const live = $('#report');
    const clone = live.cloneNode(true);
    // i valori scelti nei menu (verifiche manuali) diventano testo
    const liveSel = [...live.querySelectorAll('select')];
    [...clone.querySelectorAll('select')].forEach((sel, i) => {
      const src = liveSel[i];
      sel.replaceWith(asText(src && src.options[src.selectedIndex] ? src.options[src.selectedIndex].text : ''));
    });
    clone.hidden = false;
    // Code Inspector (prima/dopo) compilato per ogni elemento, anche se non aperto a schermo
    clone.querySelectorAll('details.ins-toggle').forEach((d) => {
      const [kind, id] = d.dataset.rule.split(/:(.+)/);
      const rule = (kind === 'violation' ? report.violations : report.incomplete).find((r) => r.id === id);
      const node = rule && rule.nodes[Number(d.dataset.node)];
      const slot = d.querySelector('.ins-slot');
      if (node && slot && !slot.innerHTML.trim()) slot.innerHTML = Inspector.render(rule, node);
    });
    clone.querySelectorAll('details').forEach((d) => d.setAttribute('open', ''));
    clone.querySelectorAll('[role="tabpanel"], #panel-issues, #panel-manual').forEach((p) => p.removeAttribute('hidden'));
    clone.querySelectorAll('#panel-tickets, .actions, .tabs, [role="tablist"], button, input, .toolbar, .screenshot-full, script').forEach((e) => e.parentNode && e.parentNode.removeChild(e));
    const title = `${t('reportTitle')} – ${report.title || report.finalUrl}`;
    return `<!doctype html><html lang="${App.lang}"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>${cssText}
html, body { background: #fff !important; color: #000 !important; }
body { margin: 0; font-size: 11pt; }
#report { max-width: none; margin: 0; padding: 0; }
.issue { break-inside: auto !important; }
.chart-card, figure, pre, tr, .fix, .sel { break-inside: avoid; }
h2, h3, h4, summary, .sel { break-after: avoid; }
</style></head><body><main>${clone.outerHTML}</main></body></html>`;
  }
  $('#btn-pdf').addEventListener('click', async () => {
    const b = $('#btn-pdf');
    if (b.disabled) return;
    b.disabled = true;
    const label = b.textContent;
    b.textContent = t('pdfMaking');
    try {
      const res = await fetch('/api/pdf', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ html: await reportHtml(), lang: App.lang, filename: baseName(), footer: `WCAG Checker · ${report.finalUrl}` }) });
      if (!res.ok) throw new Error('pdf');
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = baseName() + '.pdf';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.parentNode.removeChild(a); }, 1000);
    } catch {
      App.toast(t('pdfFail'), 'error');
    } finally {
      b.disabled = false;
      b.textContent = label;
    }
  });
  let printRestore = null;
  window.addEventListener('beforeprint', () => {
    const closed = $$('details.issue:not([open])');
    const hidden = ['#panel-issues', '#panel-manual', '#panel-guided'].map((s) => $(s)).filter((p) => p.hidden);
    closed.forEach((d) => (d.open = true));
    hidden.forEach((p) => (p.hidden = false));
    printRestore = () => { closed.forEach((d) => (d.open = false)); hidden.forEach((p) => (p.hidden = true)); };
  });
  window.addEventListener('afterprint', () => { if (printRestore) printRestore(); printRestore = null; });

  // Standard WCAG scelto (ricordato nel browser)
  $('#wcag-ver').value = store.get('wcag-version', App.data.DEFAULT_VERSION);
  $('#wcag-ver').addEventListener('change', () => store.set('wcag-version', $('#wcag-ver').value));
  // Livelli scelti (ricordati nel browser): A e AA predefiniti
  const savedLevels = App.data.cleanLevels(store.get('wcag-levels', App.data.DEFAULT_LEVELS));
  levelBoxes().forEach((b) => {
    b.checked = savedLevels.includes(b.value);
    b.addEventListener('change', () => {
      const l = levelBoxes().filter((x) => x.checked).map((x) => x.value);
      if (l.length) { store.set('wcag-levels', l); if (lastError && lastError.code === 'no_levels') showError(null); }
    });
  });
  App.scanReport = () => report;
  App.reloadPageTests = () => loadPageTests();
  App.selectReportTab = (id) => selectTab(id);

  App.onLang(() => {
    if (scanning) btn.textContent = t('scanning');
    if (lastError) showError(lastError.code, lastError.detail);
    if (lastStatus) statusEl.textContent = lastStatus();
    if (report) renderAll();
  });

  App.route('scan', {
    show() {
      const pre = new URLSearchParams(location.search).get('url');
      if (pre && !report && !scanning) { input.value = pre; form.requestSubmit(); }
    },
  });

  App.Scan = { load, envLabel };
})();
