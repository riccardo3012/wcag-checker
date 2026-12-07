'use strict';

/* Accessibility Quality Dashboard per QA Lead e Test Manager. */
(() => {
  const { $, esc, t } = App;
  const { CRITERIA, PRINCIPLES } = App.data;
  let data = null;

  async function show() {
    await App.loadProjects();
    const scope = App.store.get('wcag-dash-scope', App.lastScope());
    const projects = App.projects;
    if (scope.project && !projects.some((p) => p.name === scope.project)) scope.project = '';
    $('#db-project').innerHTML = `<option value="">${esc(t('allProjects'))}</option>` + projects.map((p) => `<option ${p.name === scope.project ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
    fillReleases(scope.release);
    load();
  }
  function fillReleases(sel) {
    const p = App.projects.find((x) => x.name === $('#db-project').value);
    const rels = p ? p.releases : [...new Set(App.projects.flatMap((x) => x.releases))];
    $('#db-release').innerHTML = `<option value="">${esc(t('allReleases'))}</option>` + rels.map((r) => `<option ${r === sel ? 'selected' : ''}>${esc(r)}</option>`).join('');
  }
  async function load() {
    const scope = { project: $('#db-project').value, release: $('#db-release').value };
    App.store.set('wcag-dash-scope', scope);
    $('#dash-body').innerHTML = `<p class="status"><span class="spinner" aria-hidden="true"></span>${esc(t('loading'))}</p>`;
    try {
      data = await App.api('GET', '/api/dashboard?' + new URLSearchParams({ ...scope, version: App.store.get('wcag-version', App.data.DEFAULT_VERSION) }));
      render();
    } catch (err) { $('#dash-body').innerHTML = `<p class="error">${esc(err.message)}</p>`; }
  }

  const pct = (v) => (v == null ? '—' : v + '%');
  function render() {
    const d = data;
    const k = d.kpi;
    const empty = !k.scans && !d.testcases.total && !k.flows;
    const demo = (d.scope.project || '').startsWith('Demo');
    $('#dash-body').innerHTML = `
      ${demo ? `<p class="source-banner">${esc(t('demoBanner'))}</p>` : ''}
      ${empty ? `<p class="empty">${esc(t('dashEmpty'))}</p>` : ''}
      <div class="kpis">
        ${kpi(t('kpiExec'), pct(k.executionProgress), t('kpiExecSub', d.testcases.total - d.testcases.not_run, d.testcases.total), k.executionProgress)}
        ${kpi(t('kpiPass'), pct(k.passRate), t('kpiPassSub', d.testcases.pass, d.testcases.fail), k.passRate)}
        ${kpi(t('kpiDefects'), k.openDefects, t('kpiDefectsSub', d.defects.manual, d.defects.automated, d.defects.flows))}
        ${kpi(t('kpiCritical'), k.criticalDefects, t('kpiCriticalSub'), null, k.criticalDefects ? 'critical' : 'ok')}
        ${kpi(t('kpiPages'), k.pagesScanned, t('kpiPagesSub', k.scans))}
        ${kpi(t('kpiFlows'), k.flows, t('kpiFlowsSub'))}
      </div>
      <div class="charts">
        <figure class="chart-card"><figcaption><h2>${esc(t('defectTrend'))}</h2><p class="chart-sub">${esc(t('defectTrendSub'))}</p></figcaption><div id="db-trend"></div></figure>
        <figure class="chart-card"><figcaption><h2>${esc(t('testStatus'))}</h2><p class="chart-sub">${esc(t('testStatusSub'))}</p></figcaption><div id="db-tests"></div></figure>
      </div>
      ${d.releases.length ? `<section class="card-box"><h2>${esc(t('releaseCompare'))}</h2><div class="table-wrap"><table class="data">
        <thead><tr><th scope="col">${esc(t('release'))}</th><th scope="col">${esc(t('sumRules'))}</th><th scope="col">${esc(t('chartElements'))}</th><th scope="col">${esc(t('imp_critical'))}</th><th scope="col">${esc(t('kpiExec'))}</th><th scope="col">${esc(t('kpiPass'))}</th></tr></thead>
        <tbody>${d.releases.map((r) => `<tr><th scope="row">${esc(r.release)}</th><td>${r.rules}</td>
          <td><span class="mini-bar"><span style="width:${Math.round((r.elements / Math.max(1, ...d.releases.map((x) => x.elements))) * 100)}%"></span></span> ${r.elements}</td>
          <td>${r.critical}</td><td>${r.tcTotal ? Math.round((r.tcExecuted / r.tcTotal) * 100) + '%' : '—'}</td><td>${pct(r.passRate)}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
      <section class="card-box"><h2>${esc(t('coverageMap', d.version))}</h2><p class="hint">${esc(t('coverageMapSub'))}</p>
        <ul class="cov-legend">${['pass', 'fail', 'blocked', 'partial', 'none'].map((s) => `<li><span class="cov-cell cov-${s}" aria-hidden="true">${covIcon(s)}</span> ${esc(t('cov_' + s))}</li>`).join('')}</ul>
        ${Object.keys(PRINCIPLES).map((p) => `<h3 class="cov-h">${esc(PRINCIPLES[p].n + '. ' + PRINCIPLES[p][App.lang])}</h3>
          <ul class="cov-grid">${d.criteria.filter((c) => c.principle === p).map((c) => `<li class="cov-cell cov-${c.status}" title="${esc(c.criterion + ' ' + CRITERIA[c.criterion][App.lang].name)}">
            <span aria-hidden="true">${covIcon(c.status)}</span> <strong>${c.criterion}</strong> <span class="sr">${esc(CRITERIA[c.criterion][App.lang].name)}: ${esc(t('cov_' + c.status))}${c.tests ? ', ' + esc(t('nTests', c.tests)) : ''}${c.autoElements ? ', ' + esc(t('nAuto', c.autoElements)) : ''}</span></li>`).join('')}</ul>`).join('')}
      </section>
      <div class="two-col">
        <section class="card-box"><h2>${esc(t('pagesTitle'))}</h2>${d.pages.length ? `<div class="table-wrap"><table class="data">
          <thead><tr><th scope="col">${esc(t('page'))}</th><th scope="col">${esc(t('chartElements'))}</th><th scope="col">${esc(t('imp_critical'))}</th><th scope="col">${esc(t('delta'))}</th></tr></thead>
          <tbody>${d.pages.map((p) => `<tr><th scope="row"><a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc(p.title && p.title !== 'Demo' ? p.title : p.url)}</a><br><span class="muted small">${esc(App.fmtDate(p.scannedAt))}</span></th>
            <td>${p.elements}</td><td>${p.perImpact.critical}</td>
            <td>${p.delta == null ? '—' : `<span class="delta ${p.delta < 0 ? 'good' : p.delta > 0 ? 'bad' : ''}">${p.delta > 0 ? '+' : ''}${p.delta}</span> <a href="#/compare/${esc(p.prevId)},${esc(p.scanId)}">${esc(t('compare'))}</a>`}</td></tr>`).join('')}</tbody></table></div>` : `<p class="muted">${esc(t('noData'))}</p>`}</section>
        <section class="card-box"><h2>${esc(t('topRules'))}</h2>${d.topRules.length ? `<ol class="top-rules">${d.topRules.map((r) => `<li><span>${esc((r.title[App.lang] || r.title.en).title)}</span> ${App.impactBadge(r.impact)}
          <span class="muted small">${esc(t('topRuleSub', r.elements, r.pages))}</span></li>`).join('')}</ol>` : `<p class="muted">${esc(t('noData'))}</p>`}</section>
      </div>
      <div class="two-col">
        <section class="card-box"><h2>${esc(t('failedTests'))} (${d.failedTests.length})</h2>${d.failedTests.length ? `<ul class="plain">${d.failedTests.slice(0, 15).map((x) => `<li><a href="#/tests/${esc(x.id)}">${esc(x.id)}</a> ${esc(x.title)} ${App.impactBadge(x.severity || 'moderate')}${x.defect ? ` <span class="muted small">${esc(x.defect)}</span>` : ''}</li>`).join('')}</ul>${d.failedTests.length > 15 ? `<p><a href="#/tests">${esc(t('seeAll'))}</a></p>` : ''}` : `<p class="muted">${esc(t('noData'))}</p>`}</section>
        <section class="card-box"><h2>${esc(t('flowRuns'))}</h2>${d.flowRuns.length ? `<ul class="plain">${d.flowRuns.map((r) => `<li><strong>${esc(r.flowName)}</strong> ${App.badge(r.status === 'passed' ? 'ok' : r.status === 'error' ? 'critical' : 'serious', t('run_' + r.status))} <span class="muted small">${esc(App.fmtDate(r.runAt))} · ${esc(t('nRules', r.totals.rules))}</span></li>`).join('')}</ul>` : `<p class="muted">${esc(t('noData'))}</p>`}</section>
      </div>
      <div class="toolbar"><button type="button" class="secondary" id="db-csv">${esc(t('downloadCsv'))}</button></div>`;

    App.renderLine($('#db-trend'), {
      labels: d.trend.map((x) => App.fmtDate(x.date + 'T12:00:00Z', false)),
      series: [{ label: t('chartElements'), slot: 1, values: d.trend.map((x) => x.elements) }, { label: t('imp_critical'), slot: 2, values: d.trend.map((x) => x.critical) }],
      aria: t('defectTrend'),
    });
    const tc = d.testcases;
    App.renderStack($('#db-tests'), [
      { label: t('tcs_pass'), value: tc.pass, cls: 'st-pass' }, { label: t('tcs_fail'), value: tc.fail, cls: 'st-fail' },
      { label: t('tcs_blocked'), value: tc.blocked, cls: 'st-blocked' }, { label: t('tcs_na'), value: tc.na, cls: 'st-na' }, { label: t('tcs_not_run'), value: tc.not_run, cls: 'st-not_run' },
    ], { aria: t('testStatus') });
    $('#db-csv').addEventListener('click', exportCsv);
  }

  function covIcon(s) { return { pass: '✓', fail: '✕', blocked: '!', partial: '◐', none: '○' }[s]; }
  function kpi(label, value, sub, progress = null, cls = '') {
    return `<div class="kpi ${cls}"><span class="kpi-l">${esc(label)}</span><span class="kpi-v">${esc(value)}</span>
      ${progress != null ? `<span class="meter" aria-hidden="true"><span style="width:${progress}%"></span></span>` : ''}
      <span class="kpi-s">${esc(sub)}</span></div>`;
  }

  function exportCsv() {
    const d = data;
    const rows = [[t('kpi'), t('value')],
      [t('kpiExec'), pct(d.kpi.executionProgress)], [t('kpiPass'), pct(d.kpi.passRate)], [t('kpiDefects'), d.kpi.openDefects], [t('kpiCritical'), d.kpi.criticalDefects], [t('kpiPages'), d.kpi.pagesScanned], [],
      [t('date'), t('chartElements'), t('imp_critical')], ...d.trend.map((x) => [x.date, x.elements, x.critical]), [],
      [t('criterion'), t('tcStatus'), t('nTestsH'), t('chartElements')], ...d.criteria.map((c) => [c.criterion, t('cov_' + c.status), c.tests, c.autoElements])];
    App.download('wcag-dashboard.csv', App.toCsv(rows), 'text/csv;charset=utf-8');
  }

  $('#db-project').addEventListener('change', () => { fillReleases(''); load(); });
  $('#db-release').addEventListener('change', load);
  $('#db-demo').addEventListener('click', async () => {
    const r = await App.api('POST', '/api/demo');
    await App.loadProjects();
    App.store.set('wcag-dash-scope', { project: r.project, release: '' });
    App.toast(t('demoLoaded'));
    show();
  });
  $('#db-demo-rm').addEventListener('click', async () => {
    await App.api('DELETE', '/api/demo');
    App.store.set('wcag-dash-scope', { project: '', release: '' });
    App.toast(t('demoRemoved'));
    show();
  });

  App.route('dashboard', { show });
  App.onLang(() => { if (App.current === 'dashboard' && data) render(); });
})();
