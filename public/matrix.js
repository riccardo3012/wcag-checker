'use strict';

/* Test multi-browser / multi-dispositivo / preferenze. */
(() => {
  const { $, $$, esc, t } = App;
  const ENGINES = ['chromium', 'firefox', 'webkit'];
  const DEVICES = ['desktop', 'mobile', 'tablet'];
  const VARIANTS = ['zoom200', 'zoom400', 'landscape', 'portrait', 'dark', 'forcedColors', 'reducedMotion'];
  let avail = null;
  let last = null;

  async function show() {
    if (!avail) {
      try { avail = (await App.api('GET', '/api/engines')).availability; } catch { avail = { chromium: true }; }
    }
    renderForm();
    if (last) renderResults();
  }

  function renderForm() {
    const checked = App.store.get('wcag-mx', { envs: ['chromium|desktop', 'chromium|mobile', 'chromium|tablet', 'firefox|desktop', 'webkit|mobile'], variants: ['zoom200', 'zoom400', 'dark', 'forcedColors'] });
    $('#mx-grid').innerHTML = `<div class="table-wrap"><table class="data mx-table">
      <thead><tr><th scope="col">${esc(t('browser'))}</th>${DEVICES.map((d) => `<th scope="col">${esc(t('dev_' + d))}</th>`).join('')}</tr></thead>
      <tbody>${ENGINES.map((e) => `<tr><th scope="row">${esc(t('eng_' + e))}${avail[e] ? '' : `<br>${App.badge('manual', t('notInstalled'))}`}</th>
        ${DEVICES.map((d) => `<td><input type="checkbox" name="mx-env" value="${e}|${d}" id="mx-${e}-${d}" ${checked.envs.includes(`${e}|${d}`) ? 'checked' : ''} ${avail[e] ? '' : 'disabled'}>
          <label for="mx-${e}-${d}" class="sr">${esc(t('eng_' + e))} ${esc(t('dev_' + d))}</label></td>`).join('')}</tr>`).join('')}</tbody></table></div>
      ${Object.values(avail).some((v) => !v) ? `<p class="hint">${esc(t('installHint'))}</p>` : ''}`;
    $('#mx-variants').innerHTML = VARIANTS.map((v) => `<label class="chip"><input type="checkbox" name="mx-var" value="${v}" ${checked.variants.includes(v) ? 'checked' : ''}> ${esc(t('var_' + v))}</label>`).join('');
    count();
  }

  function combos() {
    const envs = $$('input[name="mx-env"]:checked').map((i) => i.value.split('|'));
    const vars = $$('input[name="mx-var"]:checked').map((i) => i.value);
    const out = [{ engine: 'chromium', device: 'desktop', variant: 'default', baseline: true }];
    envs.forEach(([engine, device]) => { if (!(engine === 'chromium' && device === 'desktop')) out.push({ engine, device, variant: 'default' }); });
    vars.forEach((variant) => out.push({ engine: 'chromium', device: 'desktop', variant }));
    return out;
  }
  function count() { $('#mx-count').textContent = t('mxCount', combos().length); }
  $('#mx-form').addEventListener('change', () => {
    App.store.set('wcag-mx', { envs: $$('input[name="mx-env"]:checked').map((i) => i.value), variants: $$('input[name="mx-var"]:checked').map((i) => i.value) });
    count();
  });

  $('#mx-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = $('#mx-url').value.trim();
    if (!url) { $('#mx-url').focus(); return; }
    const c = combos();
    $('#mx-start').disabled = true;
    $('#mx-results').innerHTML = '';
    $('#mx-status').innerHTML = `<span class="spinner" aria-hidden="true"></span>${esc(t('mxRunning', 0, c.length))}`;
    try {
      const { jobId } = await App.api('POST', '/api/matrix', { url, combos: c.map(({ baseline, ...x }) => x) });
      last = await App.waitJob(jobId, (j) => { if (j.total) $('#mx-status').innerHTML = `<span class="spinner" aria-hidden="true"></span>${esc(t('mxRunning', j.done, j.total))}`; });
      $('#mx-status').textContent = t('mxDone');
      renderResults();
    } catch (err) { $('#mx-status').textContent = err.message; }
    finally { $('#mx-start').disabled = false; }
  });

  const envName = (r) => `${t('eng_' + r.engine)} · ${t('dev_' + r.device)}${r.variant !== 'default' ? ' · ' + t('var_' + r.variant) : ''}`;

  function renderResults() {
    const res = last.results;
    const base = res.find((r) => r.engine === 'chromium' && r.device === 'desktop' && r.variant === 'default' && r.status === 'ok');
    const baseIds = new Set(base ? base.summary.ruleIds : []);
    $('#mx-results').innerHTML = `<h2>${esc(t('mxResults'))}</h2>
      <p class="hint">${esc(t('mxBaselineNote'))}</p>
      <div class="table-wrap"><table class="data">
      <thead><tr><th scope="col">${esc(t('environment'))}</th><th scope="col">${esc(t('sumRules'))}</th>
        <th scope="col">${esc(t('imp_critical'))}</th><th scope="col">${esc(t('imp_serious'))}</th><th scope="col">${esc(t('imp_moderate'))}</th><th scope="col">${esc(t('imp_minor'))}</th>
        <th scope="col">${esc(t('mxOnlyHere'))}</th><th scope="col">${esc(t('preview_'))}</th><th scope="col">${esc(t('actions'))}</th></tr></thead>
      <tbody>${res.map((r, i) => {
        if (r.status !== 'ok') {
          return `<tr><th scope="row">${esc(envName(r))}</th><td colspan="8">${r.status === 'unavailable' ? App.badge('manual', t('notInstalled')) : `<span class="error">${esc(App.errorText(r.error, r.detail))}</span>`}</td></tr>`;
        }
        const only = r.summary.ruleIds.filter((id) => !baseIds.has(id));
        const pi = r.summary.perImpact;
        return `<tr class="${r === base ? 'baseline' : ''}">
          <th scope="row">${esc(envName(r))}${r === base ? `<br>${App.badge('partial', t('baseline'))}` : ''}</th>
          <td>${r.summary.rules}</td><td>${pi.critical}</td><td>${pi.serious}</td><td>${pi.moderate}</td><td>${pi.minor}</td>
          <td>${only.length ? only.map((id) => `<code class="bad">${esc(id)}</code>`).join(' ') : '—'}</td>
          <td>${r.report.pageScreenshot ? `<img class="thumb" src="data:image/jpeg;base64,${r.report.pageScreenshot}" alt="${esc(t('mxShotAlt', envName(r)))}">` : ''}</td>
          <td><button type="button" class="small secondary" data-mx="${i}">${esc(t('openReport'))}</button></td>
        </tr>`;
      }).join('')}</tbody></table></div>
      <div class="toolbar"><button type="button" class="secondary" id="mx-csv">${esc(t('downloadCsv'))}</button></div>`;
    $('#mx-csv').addEventListener('click', () => {
      const rows = [[t('environment'), t('sumRules'), t('imp_critical'), t('imp_serious'), t('imp_moderate'), t('imp_minor'), t('mxOnlyHere'), 'status']];
      res.forEach((r) => rows.push([envName(r), r.summary?.rules ?? '', r.summary?.perImpact.critical ?? '', r.summary?.perImpact.serious ?? '', r.summary?.perImpact.moderate ?? '', r.summary?.perImpact.minor ?? '',
        r.summary ? r.summary.ruleIds.filter((id) => !baseIds.has(id)).join(' ') : '', r.status]));
      App.download('wcag-multi-ambiente.csv', App.toCsv(rows), 'text/csv;charset=utf-8');
    });
  }
  $('#mx-results').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mx]');
    if (!b) return;
    const r = last.results[Number(b.dataset.mx)];
    App.Scan.load(r.report, { kind: 'matrix', label: t('fromMatrix', envName(r)) });
    App.go('scan');
  });

  App.route('matrix', { show });
  App.onLang(() => { if (App.current === 'matrix') { renderForm(); if (last) renderResults(); } });
})();
