'use strict';

/* Archivio scansioni e confronto pre-fix / post-fix. */
(() => {
  const { $, esc, t } = App;
  let list = [];
  const selected = new Set();

  async function load() {
    try { list = await App.api('GET', '/api/scans'); } catch (err) { App.toast(err.message, 'error'); list = []; }
    const projects = [...new Set(list.map((s) => s.project).filter(Boolean))].sort();
    const cur = $('#ar-filter').value;
    $('#ar-filter').innerHTML = `<option value="">${esc(t('allProjects'))}</option>` + projects.map((p) => `<option ${p === cur ? 'selected' : ''}>${esc(p)}</option>`).join('');
    render();
  }

  function render() {
    const p = $('#ar-filter').value;
    const q = $('#ar-search').value.trim().toLowerCase();
    const shown = list.filter((s) => (!p || s.project === p) && (!q || `${s.name} ${s.finalUrl} ${s.release}`.toLowerCase().includes(q)));
    [...selected].forEach((id) => { if (!list.some((s) => s.id === id)) selected.delete(id); });
    const box = $('#archive-list');
    if (!shown.length) { box.innerHTML = `<p class="empty">${esc(t('archiveEmpty'))}</p>`; updateCompare(); return; }
    // Raggruppa per pagina
    const byPage = new Map();
    shown.forEach((s) => { if (!byPage.has(s.pageKey)) byPage.set(s.pageKey, []); byPage.get(s.pageKey).push(s); });
    box.innerHTML = [...byPage].map(([key, scans]) => `<section class="group">
      <h2 class="group-title"><span>${esc(scans[0].title || key)}</span></h2>
      <p class="group-sub">${esc(scans[0].finalUrl)} · ${esc(t('nScans', scans.length))}</p>
      <div class="table-wrap"><table class="data">
        <thead><tr><th scope="col"><span class="sr">${esc(t('select'))}</span></th><th scope="col">${esc(t('scanName'))}</th><th scope="col">${esc(t('date'))}</th>
          <th scope="col">${esc(t('project'))} / ${esc(t('release'))}</th><th scope="col">${esc(t('sumRules'))}</th><th scope="col">${esc(t('chartElements'))}</th><th scope="col">${esc(t('imp_critical'))}</th><th scope="col">${esc(t('actions'))}</th></tr></thead>
        <tbody>${scans.map((s) => `<tr>
          <td><input type="checkbox" data-sel="${esc(s.id)}" id="sel-${esc(s.id)}" ${selected.has(s.id) ? 'checked' : ''} aria-label="${esc(t('selectFor', s.name))}"></td>
          <th scope="row">${esc(s.name)}${s.demo ? ` ${App.badge('manual', 'demo')}` : ''}${s.notes ? `<br><span class="muted small">${esc(s.notes)}</span>` : ''}</th>
          <td>${esc(App.fmtDate(s.scannedAt))}</td>
          <td>${esc(s.project || '—')}${s.release ? ` / ${esc(s.release)}` : ''}</td>
          <td>${s.totals.rules}</td><td>${s.totals.elements}</td><td>${s.totals.perImpact.critical}</td>
          <td class="nowrap"><button type="button" class="secondary small" data-open="${esc(s.id)}">${esc(t('open'))}</button>
            <button type="button" class="secondary small" data-edit="${esc(s.id)}">${esc(t('edit'))}</button>
            <button type="button" class="secondary small danger" data-del="${esc(s.id)}">${esc(t('delete'))}<span class="sr"> ${esc(s.name)}</span></button></td>
        </tr>`).join('')}</tbody></table></div></section>`).join('');
    updateCompare();
  }

  function updateCompare() {
    const sel = list.filter((s) => selected.has(s.id));
    const ok = sel.length === 2 && sel[0].pageKey === sel[1].pageKey;
    $('#ar-compare').disabled = !ok;
    $('#ar-hint').textContent = sel.length === 2 && !ok ? t('compareSamePage') : sel.length ? t('nSelected', sel.length) : t('compareHint');
  }

  $('#archive-list').addEventListener('change', (e) => {
    const id = e.target.dataset.sel;
    if (!id) return;
    if (e.target.checked) selected.add(id); else selected.delete(id);
    if (selected.size > 2) { const first = [...selected][0]; selected.delete(first); const cb = document.getElementById('sel-' + first); if (cb) cb.checked = false; }
    updateCompare();
  });
  $('#archive-list').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.open) {
      try {
        const s = await App.api('GET', '/api/scans/' + b.dataset.open);
        App.Scan.load(s, { kind: 'archive', id: s.id, label: t('savedAs', s.name) });
        App.go('scan');
      } catch (err) { App.toast(err.message, 'error'); }
    } else if (b.dataset.edit) {
      const s = list.find((x) => x.id === b.dataset.edit);
      const v = await App.formDialog({ title: t('edit'), fields: [{ name: 'name', label: t('scanName'), value: s.name, required: true }, ...App.scopeFields(s), { name: 'notes', label: t('notes'), type: 'textarea', value: s.notes }] });
      if (!v) return;
      await App.api('PATCH', '/api/scans/' + s.id, v);
      App.loadProjects();
      load();
    } else if (b.dataset.del) {
      if (!(await App.confirm(t('confirmDelete')))) return;
      await App.api('DELETE', '/api/scans/' + b.dataset.del);
      selected.delete(b.dataset.del);
      App.toast(t('deleted'));
      load();
    }
  });
  $('#ar-filter').addEventListener('change', render);
  $('#ar-search').addEventListener('input', render);
  $('#ar-compare').addEventListener('click', () => {
    const [a, b] = list.filter((s) => selected.has(s.id)).sort((x, y) => x.scannedAt.localeCompare(y.scannedAt));
    App.go('compare', `${a.id},${b.id}`);
  });

  App.route('archive', { show: load });

  // --- Confronto ---------------------------------------------------------------------------
  const STATUS_CLS = { fixed: 'ok', improved: 'ok', unchanged: 'manual', changed: 'moderate', regressed: 'serious', new: 'critical', not_verified: 'manual' };
  let lastCompare = null;

  async function showCompare(param) {
    const box = $('#compare-body');
    const [a, b] = String(param || '').split(',');
    if (!a || !b) { box.innerHTML = `<p class="empty">${esc(t('compareHint'))}</p>`; return; }
    box.innerHTML = `<p class="status"><span class="spinner" aria-hidden="true"></span>${esc(t('loading'))}</p>`;
    try {
      lastCompare = await App.api('GET', `/api/compare?before=${encodeURIComponent(a)}&after=${encodeURIComponent(b)}`);
      renderCompare();
    } catch (err) { box.innerHTML = `<p class="error">${esc(err.message)}</p>`; }
  }

  // Avviso quando le due scansioni non hanno lo stesso profilo (versione, livelli, opzioni)
  function scopeNotice(c) {
    const sc = c.scope;
    if (!sc || sc.same) return '';
    const desc = (p) => [`WCAG ${p.version} ${p.levels.join('/')}`, p.bestPractices ? t('cmpScopeBp') : '', p.documents ? t('cmpScopeDocs') : '',
      p.legacy ? t('cmpScopeLegacy') : ''].filter(Boolean).join(' · ');
    return `<div class="notice warn" role="note"><p><strong>${esc(t('cmpScopeDiff'))}</strong> ${esc(t('cmpScopeDiffHint'))}</p>
      <ul><li>${esc(t('before'))}: ${esc(desc(sc.before))}</li><li>${esc(t('after'))}: ${esc(desc(sc.after))}</li></ul></div>`;
  }

  // Perché un elemento non è stato verificato (documento non scaricato o letto in parte)
  function gapText(u) {
    const why = u.reason === 'encrypted' ? t('cmpGapEncrypted', t('chk_' + u.check))
      : u.reason === 'not_checked' ? t('cmpGapNotChecked', t('chk_' + u.check))
      : u.reason === 'incomplete' ? t('cmpGapIncomplete')
      : u.reason === 'unreadable' ? t('cmpGapUnreadable', u.unreadablePages, u.pages || u.unreadablePages)
      : u.reason === 'partial' ? t('cmpGapPartial', u.pagesChecked, u.pages)
      : u.httpStatus ? t('cmpGapHttp', u.httpStatus)
        : t('cmpGapReason_' + (['missing', 'too_big', 'private_host', 'skipped', 'manual'].includes(u.reason) ? u.reason : 'download'));
    if (u.reason === 'incomplete') return t(u.side === 'before' ? 'cmpGapIncBefore' : 'cmpGapIncAfter');
    return t(u.side === 'before' ? 'cmpGapBefore' : 'cmpGapAfter', why);
  }
  const ruleNote = (r) => [r.notRunIn ? t('cmpNotRunIn_' + r.notRunIn) : '', ...r.unverified.map((u) => `${u.url ? u.url.split('/').pop() : u.selector}: ${gapText(u)}`)].filter(Boolean).join('; ');

  function renderCompare() {
    const c = lastCompare;
    if (!c) return;
    const T = c.totals;
    const delta = (x, y) => { const d = y - x; return d === 0 ? '±0' : (d > 0 ? '+' : '') + d; };
    const dCls = (x, y) => (y < x ? 'good' : y > x ? 'bad' : '');
    const ruleTitle = (r) => (r.text[App.lang] || r.text.en).title;
    $('#compare-body').innerHTML = `
      <p class="meta">${esc(c.before.finalUrl)}</p>
      <div class="compare-head">
        <div class="card"><span class="l">${esc(t('before'))}</span><strong>${esc(c.before.name)}</strong><span class="muted">${esc(App.fmtDate(c.before.scannedAt))}</span><span class="muted small">${esc(t('coverage'))}: ${esc(App.coverageLine(c.before))}</span></div>
        <div class="arrow" aria-hidden="true">→</div>
        <div class="card"><span class="l">${esc(t('after'))}</span><strong>${esc(c.after.name)}</strong><span class="muted">${esc(App.fmtDate(c.after.scannedAt))}</span><span class="muted small">${esc(t('coverage'))}: ${esc(App.coverageLine(c.after))}</span></div>
      </div>
      ${scopeNotice(c)}
      <div class="summary">
        <div class="card"><span class="n">${T.before.rules} → ${T.after.rules}</span><span class="l">${esc(t('sumRules'))} <span class="delta ${dCls(T.before.rules, T.after.rules)}">${delta(T.before.rules, T.after.rules)}</span></span></div>
        <div class="card"><span class="n">${T.before.elements} → ${T.after.elements}</span><span class="l">${esc(t('chartElements'))} <span class="delta ${dCls(T.before.elements, T.after.elements)}">${delta(T.before.elements, T.after.elements)}</span></span></div>
        <div class="card critical"><span class="n">${T.before.critical} → ${T.after.critical}</span><span class="l">${esc(t('imp_critical'))} <span class="delta ${dCls(T.before.critical, T.after.critical)}">${delta(T.before.critical, T.after.critical)}</span></span></div>
        <div class="card ok"><span class="n">${T.fixedElements}</span><span class="l">${esc(t('fixedElements'))}</span></div>
        <div class="card ${T.newElements ? 'critical' : ''}"><span class="n">${T.newElements}</span><span class="l">${esc(t('newElements'))}</span></div>
        ${T.unverifiedElements ? `<div class="card manual"><span class="n">${T.unverifiedElements}</span><span class="l">${esc(t('cmpUnverifiedEls'))}</span></div>` : ''}
        ${T.notVerified ? `<div class="card manual"><span class="n">${T.notVerified}</span><span class="l">${esc(t('cmpNotVerifiedRules'))}</span></div>` : ''}
      </div>
      ${T.unverifiedElements || T.notVerified ? `<p class="hint">${esc(t('cmpPendingNote'))}</p>` : ''}
      <div class="table-wrap"><table class="data">
        <caption>${esc(t('compareByRule'))}</caption>
        <thead><tr><th scope="col">${esc(t('chartRule'))}</th><th scope="col">${esc(t('cmpStatus'))}</th><th scope="col">${esc(t('before'))}</th><th scope="col">${esc(t('after'))}</th><th scope="col">${esc(t('fixedElements'))}</th><th scope="col">${esc(t('newElements'))}</th></tr></thead>
        <tbody>${c.rules.map((r, i) => `<tr>
          <th scope="row">${esc(ruleTitle(r))}<br><span class="muted small">${esc(r.id)} · ${esc(r.criteria.join(', '))} · ${esc(t('imp_' + r.impact))}</span>
            ${r.unverified && r.unverified.length ? `<ul class="cmp-gaps">${r.unverified.map((u) => `<li><code>${esc(u.url ? decodeURIComponent(u.url.split('/').pop()) : u.selector)}</code> · ${esc(gapText(u))}</li>`).join('')}</ul>` : ''}
            ${r.fixed.length || r.added.length ? `<details class="cmp-details"><summary>${esc(t('details'))}</summary>
              ${r.fixed.length ? `<p class="good">${esc(t('fixedElements'))}:</p><ul>${r.fixed.map((n) => `<li><code>${esc(n.selector)}</code></li>`).join('')}</ul>` : ''}
              ${r.added.length ? `<p class="bad">${esc(t('newElements'))}:</p><ul>${r.added.map((n) => `<li><code>${esc(n.selector)}</code><pre><code>${esc(n.html)}</code></pre></li>`).join('')}</ul>` : ''}
            </details>` : ''}</th>
          <td>${App.badge(STATUS_CLS[r.status], t('cmp_' + r.status))}${r.notRunIn ? `<br><span class="muted small">${esc(t('cmpNotRunIn_' + r.notRunIn))}</span>` : ''}</td>
          <td>${r.before}</td><td>${r.after}</td><td>${r.fixed.length}</td><td>${r.added.length}</td>
        </tr>`).join('')}</tbody></table></div>
      ${c.before.pageScreenshot && c.after.pageScreenshot ? `<div class="shots-compare">
        <figure><figcaption>${esc(t('before'))}</figcaption><img src="data:image/jpeg;base64,${c.before.pageScreenshot}" alt="${esc(t('shotBefore'))}"></figure>
        <figure><figcaption>${esc(t('after'))}</figcaption><img src="data:image/jpeg;base64,${c.after.pageScreenshot}" alt="${esc(t('shotAfter'))}"></figure></div>` : ''}
      <div class="toolbar"><button type="button" class="secondary" id="cmp-csv">${esc(t('downloadCsv'))}</button></div>`;
    $('#cmp-csv').addEventListener('click', () => {
      const rows = [[t('chartRule'), 'ID', t('cmpStatus'), t('before'), t('after'), t('fixedElements'), t('newElements'), t('cmpUnverifiedCol'), t('coverage')],
        ...c.rules.map((r) => [ruleTitle(r), r.id, t('cmp_' + r.status), r.before, r.after, r.fixed.length, r.added.length, (r.unverified || []).length, ruleNote(r)])];
      App.download('wcag-confronto.csv', App.toCsv(rows), 'text/csv;charset=utf-8');
    });
  }

  App.route('compare', { show: showCompare });
  App.onLang(() => { if (App.current === 'archive') render(); if (App.current === 'compare') renderCompare(); });
})();
