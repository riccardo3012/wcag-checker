'use strict';

/* Gestione casi di test manuali. */
(() => {
  const { $, esc, t, store } = App;
  const { CRITERIA } = App.data;
  const STATUSES = ['not_run', 'pass', 'fail', 'blocked', 'na'];
  const SEVERITIES = ['critical', 'serious', 'moderate', 'minor'];
  const ENV_SUGGEST = ['Chrome + NVDA / Windows 11', 'Firefox + NVDA / Windows 11', 'Edge + JAWS / Windows 11', 'Safari + VoiceOver / macOS', 'Safari + VoiceOver / iOS', 'Chrome + TalkBack / Android', 'Chrome / zoom 200%', 'Chrome / zoom 400%'];
  const cmpCrit = (a, b) => { const pa = a.split('.').map(Number), pb = b.split('.').map(Number); return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2]; };
  const critOptions = Object.keys(CRITERIA).sort(cmpCrit);

  let rows = [];
  let current = null; // caso di test aperto (copia di lavoro)

  async function load(openId) {
    try { rows = await App.api('GET', '/api/testcases'); } catch (err) { App.toast(err.message, 'error'); rows = []; }
    fillFilters();
    renderList();
    if (openId) open(openId);
  }

  function fillFilters() {
    const set = (sel, values, allLabel) => {
      const el = $(sel), cur = el.value;
      el.innerHTML = `<option value="">${esc(allLabel)}</option>` + values.map((v) => `<option value="${esc(v.value ?? v)}" ${String(v.value ?? v) === cur ? 'selected' : ''}>${esc(v.label ?? v)}</option>`).join('');
    };
    const scope = App.lastScope();
    if (!$('#tc-f-project').dataset.init) { $('#tc-f-project').dataset.init = '1'; }
    set('#tc-f-project', [...new Set(rows.map((r) => r.project).filter(Boolean))].sort(), t('allProjects'));
    set('#tc-f-release', [...new Set(rows.filter((r) => !$('#tc-f-project').value || r.project === $('#tc-f-project').value).map((r) => r.release).filter(Boolean))].sort(), t('allReleases'));
    set('#tc-f-status', STATUSES.map((s) => ({ value: s, label: t('tcs_' + s) })), t('allStatuses'));
    void scope;
  }

  function filtered() {
    const p = $('#tc-f-project').value, r = $('#tc-f-release').value, s = $('#tc-f-status').value, q = $('#tc-f-q').value.trim().toLowerCase();
    return rows.filter((x) => (!p || x.project === p) && (!r || x.release === r) && (!s || x.status === s) &&
      (!q || `${x.id} ${x.title} ${x.criterion} ${x.url} ${x.tester}`.toLowerCase().includes(q)))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  function renderList() {
    const list = filtered();
    const counts = STATUSES.map((s) => `${t('tcs_' + s)}: ${list.filter((x) => x.status === s).length}`).join(' · ');
    $('#tc-count').textContent = `${t('nTests', list.length)} — ${counts}`;
    if (!list.length) { $('#tc-list').innerHTML = `<p class="empty">${esc(t('tcEmpty'))}</p>`; return; }
    $('#tc-list').innerHTML = `<div class="table-wrap"><table class="data tc-table">
      <thead><tr><th scope="col">ID</th><th scope="col">${esc(t('tcTitle'))}</th><th scope="col">${esc(t('tcStatus'))}</th><th scope="col">${esc(t('tcSeverity'))}</th><th scope="col">${esc(t('tester'))}</th><th scope="col">${esc(t('tcExecutedAt'))}</th></tr></thead>
      <tbody>${list.map((x) => `<tr class="${current && current.id === x.id ? 'selected' : ''}">
        <td><button type="button" class="link-btn" data-open="${esc(x.id)}">${esc(x.id)}</button></td>
        <td>${esc(x.title)}${x.demo ? ` ${App.badge('manual', 'demo')}` : ''}<br><span class="muted small">${esc(x.project || '')}${x.release ? ' / ' + esc(x.release) : ''}${x.url ? ' · ' + esc(x.url) : ''}</span></td>
        <td>${App.statusBadge(x.status)}</td>
        <td>${App.impactBadge(x.severity || 'moderate')}</td>
        <td>${esc(x.tester || '—')}</td>
        <td class="nowrap">${esc(x.executedAt ? App.fmtDate(x.executedAt) : '—')}</td>
      </tr>`).join('')}</tbody></table></div>`;
  }

  function open(id) {
    const r = rows.find((x) => x.id === id);
    if (!r) return;
    current = JSON.parse(JSON.stringify(r));
    renderDetail();
    renderList();
    $('#tc-detail').hidden = false;
    $('#tc-d-title').focus();
    if (location.hash !== '#/tests/' + id) history.replaceState(null, '', '#/tests/' + id);
  }

  const localDT = (iso) => { if (!iso) return ''; const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

  function renderDetail() {
    const c = current;
    const opt = (list, val, lab) => list.map((v) => `<option value="${esc(v)}" ${v === val ? 'selected' : ''}>${esc(lab(v))}</option>`).join('');
    $('#tc-detail').innerHTML = `
      <form id="tc-form" class="tc-form" novalidate>
        <div class="dialog-head">
          <h2 id="tc-d-title" tabindex="-1">${esc(c.id)}</h2>
          <button type="button" class="icon-btn" id="tc-close" aria-label="${esc(t('close'))}">✕</button>
        </div>
        <div class="exec-bar" role="group" aria-label="${esc(t('quickExec'))}">
          <span>${esc(t('quickExec'))}:</span>
          <button type="button" class="small st-pass-btn" data-quick="pass">${esc(t('tcs_pass'))}</button>
          <button type="button" class="small st-fail-btn" data-quick="fail">${esc(t('tcs_fail'))}</button>
          <button type="button" class="small secondary" data-quick="blocked">${esc(t('tcs_blocked'))}</button>
          <button type="button" class="small secondary" data-quick="na">${esc(t('tcs_na'))}</button>
        </div>
        <div class="form-grid">
          <div class="field span2"><label for="f-title">${esc(t('tcTitle'))} *</label><input id="f-title" name="title" required value="${esc(c.title)}"></div>
          <div class="field"><label for="f-criterion">${esc(t('criterion'))}</label><select id="f-criterion" name="criterion">${opt(critOptions, c.criterion, (k) => `${k} ${CRITERIA[k][App.lang].name} (${CRITERIA[k].level})`)}</select></div>
          <div class="field"><label for="f-severity">${esc(t('tcSeverity'))}</label><select id="f-severity" name="severity">${opt(SEVERITIES, c.severity || 'moderate', (k) => t('imp_' + k))}</select></div>
          <div class="field"><label for="f-status">${esc(t('tcStatus'))}</label><select id="f-status" name="status">${opt(STATUSES, c.status, (k) => t('tcs_' + k))}</select></div>
          <div class="field"><label for="f-url">${esc(t('page'))}</label><input id="f-url" name="url" type="url" value="${esc(c.url || '')}"></div>
          <div class="field"><label for="f-project">${esc(t('project'))}</label><input id="f-project" name="project" value="${esc(c.project || '')}" list="dl-projects"></div>
          <div class="field"><label for="f-release">${esc(t('release'))}</label><input id="f-release" name="release" value="${esc(c.release || '')}" list="dl-releases"></div>
          <div class="field span2"><label for="f-pre">${esc(t('tcPreconditions'))}</label><textarea id="f-pre" name="preconditions" rows="2">${esc(c.preconditions || '')}</textarea></div>
          <div class="field span2"><label for="f-steps">${esc(t('tcSteps'))}</label><textarea id="f-steps" name="steps" rows="5" aria-describedby="f-steps-h">${esc((c.steps || []).join('\n'))}</textarea><p id="f-steps-h" class="hint">${esc(t('stepsHint'))}</p></div>
          <div class="field span2"><label for="f-expected">${esc(t('tcExpected'))}</label><textarea id="f-expected" name="expected" rows="2">${esc(c.expected || '')}</textarea></div>
          <div class="field span2"><label for="f-actual">${esc(t('tcActual'))}</label><textarea id="f-actual" name="actual" rows="3">${esc(c.actual || '')}</textarea></div>
          <div class="field"><label for="f-env">${esc(t('environment'))}</label><input id="f-env" name="environment" value="${esc(c.environment || '')}" list="dl-env"></div>
          <div class="field"><label for="f-tester">${esc(t('tester'))}</label><input id="f-tester" name="tester" value="${esc(c.tester || '')}" autocomplete="name"></div>
          <div class="field"><label for="f-exec">${esc(t('tcExecutedAt'))}</label><input id="f-exec" name="executedAt" type="datetime-local" value="${esc(localDT(c.executedAt))}"></div>
          <div class="field"><label for="f-defect">${esc(t('tcDefect'))}</label><input id="f-defect" name="defect" value="${esc(c.defect || '')}" placeholder="JIRA-123"></div>
        </div>
        <datalist id="dl-env">${ENV_SUGGEST.map((e) => `<option value="${esc(e)}">`).join('')}</datalist>
        <datalist id="dl-projects">${App.projects.map((p) => `<option value="${esc(p.name)}">`).join('')}</datalist>
        <datalist id="dl-releases">${[...new Set(App.projects.flatMap((p) => p.releases))].map((r) => `<option value="${esc(r)}">`).join('')}</datalist>

        <fieldset class="evidence">
          <legend>${esc(t('tcEvidence'))}</legend>
          <ul class="ev-list">${(c.evidence || []).map((e, i) => `<li>
            ${e.file && /^image\//.test(e.mime || '') ? `<a href="/evidence/${esc(e.file)}" target="_blank" rel="noopener"><img src="/evidence/${esc(e.file)}" alt="${esc(e.name || t('evidenceImg'))}"></a>` : ''}
            ${e.file && !/^image\//.test(e.mime || '') ? `<a href="/evidence/${esc(e.file)}" target="_blank" rel="noopener">${esc(e.name || e.file)}</a>` : ''}
            ${e.text ? `<p>${esc(e.text)}</p>` : ''}
            <button type="button" class="small secondary danger" data-ev-del="${i}">${esc(t('remove'))}</button></li>`).join('') || `<li class="muted">${esc(t('noEvidence'))}</li>`}</ul>
          <div class="row wrap-row">
            <label for="ev-file" class="button secondary small">${esc(t('addFile'))}</label>
            <input id="ev-file" type="file" class="sr" accept="image/*,application/pdf,video/webm,video/mp4,text/plain" multiple>
            <label for="ev-text" class="sr">${esc(t('evidenceNote'))}</label>
            <input id="ev-text" type="text" placeholder="${esc(t('evidenceNotePh'))}">
            <button type="button" class="small secondary" id="ev-add-text">${esc(t('addNote'))}</button>
          </div>
        </fieldset>

        ${(c.history || []).length ? `<details class="history"><summary>${esc(t('tcHistory'))} (${c.history.length})</summary>
          <div class="table-wrap"><table class="data"><thead><tr><th scope="col">${esc(t('date'))}</th><th scope="col">${esc(t('tcStatus'))}</th><th scope="col">${esc(t('tester'))}</th><th scope="col">${esc(t('environment'))}</th><th scope="col">${esc(t('tcActual'))}</th></tr></thead>
          <tbody>${[...c.history].reverse().map((h) => `<tr><td class="nowrap">${esc(App.fmtDate(h.executedAt))}</td><td>${App.statusBadge(h.status)}</td><td>${esc(h.tester || '—')}</td><td>${esc(h.environment || '—')}</td><td>${esc(h.actual || '')}</td></tr>`).join('')}</tbody></table></div></details>` : ''}

        <div class="dialog-actions">
          <button type="submit">${esc(t('save'))}</button>
          <button type="button" class="secondary" id="tc-dup">${esc(t('duplicate'))}</button>
          <button type="button" class="secondary danger" id="tc-del">${esc(t('delete'))}</button>
          <span class="muted small">${esc(t('createdUpdated', App.fmtDate(c.createdAt), App.fmtDate(c.updatedAt)))}</span>
        </div>
      </form>`;
  }

  function readForm() {
    const f = $('#tc-form');
    const v = (n) => f.elements[n].value;
    const exec = v('executedAt');
    return {
      title: v('title'), criterion: v('criterion'), severity: v('severity'), status: v('status'), url: v('url'), project: v('project'), release: v('release'),
      preconditions: v('preconditions'), steps: v('steps').split('\n').map((s) => s.replace(/^\s*\d+[.)]\s*/, '').trim()).filter(Boolean),
      expected: v('expected'), actual: v('actual'), environment: v('environment'), tester: v('tester'), defect: v('defect'),
      executedAt: exec ? new Date(exec).toISOString() : undefined, evidence: current.evidence || [],
    };
  }

  async function save(extra = {}) {
    const f = $('#tc-form');
    if (!f.reportValidity()) return;
    const data = { ...readForm(), ...extra };
    if (data.tester) store.set('wcag-tester', data.tester);
    if (data.environment) store.set('wcag-env', data.environment);
    try {
      const saved = await App.api('PUT', '/api/testcases/' + current.id, data);
      rows = rows.map((r) => (r.id === saved.id ? saved : r));
      current = JSON.parse(JSON.stringify(saved));
      renderDetail();
      renderList();
      App.toast(t('tcSaved', saved.id));
      App.loadProjects();
    } catch (err) { App.toast(err.message, 'error'); }
  }

  $('#tc-detail').addEventListener('submit', (e) => { e.preventDefault(); save(); });
  $('#tc-detail').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'tc-close') { $('#tc-detail').hidden = true; current = null; renderList(); history.replaceState(null, '', '#/tests'); return; }
    if (b.dataset.quick) {
      const f = $('#tc-form');
      if (!f.elements.tester.value) f.elements.tester.value = store.get('wcag-tester', '');
      if (!f.elements.environment.value) f.elements.environment.value = store.get('wcag-env', '');
      save({ status: b.dataset.quick, executedAt: new Date().toISOString(), tester: f.elements.tester.value, environment: f.elements.environment.value });
      return;
    }
    if (b.dataset.evDel !== undefined) {
      current.evidence.splice(Number(b.dataset.evDel), 1);
      save();
      return;
    }
    if (b.id === 'ev-add-text') {
      const txt = $('#ev-text').value.trim();
      if (!txt) return;
      current.evidence = [...(current.evidence || []), { text: txt }];
      save();
      return;
    }
    if (b.id === 'tc-del') {
      if (!(await App.confirm(t('confirmDelete')))) return;
      await App.api('DELETE', '/api/testcases/' + current.id);
      rows = rows.filter((r) => r.id !== current.id);
      current = null;
      $('#tc-detail').hidden = true;
      renderList();
      App.toast(t('deleted'));
      return;
    }
    if (b.id === 'tc-dup') {
      const copy = { ...readForm(), status: 'not_run', actual: '', executedAt: undefined, evidence: [], tester: '' };
      const created = await App.api('POST', '/api/testcases', copy);
      rows.push(created);
      open(created.id);
      App.toast(t('tcSaved', created.id));
    }
  });
  $('#tc-detail').addEventListener('change', async (e) => {
    if (e.target.id !== 'ev-file') return;
    for (const file of e.target.files) {
      if (file.size > 15 * 1024 * 1024) { App.toast(t('fileTooBig'), 'error'); continue; }
      try {
        const up = await App.api('POST', '/api/evidence', file);
        current.evidence = [...(current.evidence || []), { file: up.file, mime: up.mime, name: file.name }];
      } catch (err) { App.toast(err.message, 'error'); }
    }
    save();
  });

  $('#tc-list').addEventListener('click', (e) => { const b = e.target.closest('[data-open]'); if (b) open(b.dataset.open); });
  ['#tc-f-project', '#tc-f-release', '#tc-f-status'].forEach((s) => $(s).addEventListener('change', () => { if (s === '#tc-f-project') fillFilters(); renderList(); }));
  $('#tc-f-q').addEventListener('input', renderList);

  $('#tc-new').addEventListener('click', async () => {
    const v = await App.formDialog({ title: t('tcNew'), fields: [
      { name: 'criterion', label: t('criterion'), type: 'select', value: '1.1.1', options: critOptions.map((k) => ({ value: k, label: `${k} ${CRITERIA[k][App.lang].name}` })) },
      { name: 'url', label: t('page'), type: 'url' }, ...App.scopeFields()] });
    if (!v) return;
    App.saveScope(v);
    // Parte dal modello del criterio, poi si modifica nel dettaglio
    const [created] = await App.api('POST', '/api/testcases/generate', { criteria: [v.criterion], url: v.url, project: v.project, release: v.release, lang: App.lang }).catch(() => []);
    if (created) { rows.push(created); open(created.id); }
    else {
      const c = await App.api('POST', '/api/testcases', { criterion: v.criterion, title: `${v.criterion} ${CRITERIA[v.criterion][App.lang].name}`, url: v.url, project: v.project, release: v.release });
      rows.push(c); open(c.id);
    }
    App.loadProjects();
  });

  $('#tc-generate').addEventListener('click', async () => {
    const v = await App.formDialog({ title: t('tcGenerate'), fields: [
      { name: 'url', label: t('page'), type: 'url', hint: t('genUrlHint') }, ...App.scopeFields(),
      { name: 'which', label: t('ptWhich'), type: 'select', value: 'all', options: [{ value: 'all', label: t('ptAll') }, { value: 'manual', label: t('ptManualOnly') }, { value: 'partial', label: t('ptPartialOnly') }] }],
      submitLabel: t('generate') });
    if (!v) return;
    App.saveScope(v);
    const criteria = App.data.criteriaFor(App.store.get('wcag-version', App.data.DEFAULT_VERSION), App.store.get('wcag-levels', App.data.DEFAULT_LEVELS)).filter((k) => v.which === 'all' || CRITERIA[k].auto === v.which);
    try {
      const created = await App.api('POST', '/api/testcases/generate', { criteria, url: v.url, project: v.project, release: v.release, lang: App.lang });
      App.toast(t('tcCreated', created.length));
      App.loadProjects();
      load();
    } catch (err) { App.toast(err.message, 'error'); }
  });

  $('#tc-csv').addEventListener('click', () => {
    const head = ['ID', t('criterion'), t('tcTitle'), t('tcSeverity'), t('tcStatus'), t('page'), t('project'), t('release'), t('tcPreconditions'), t('tcSteps'), t('tcExpected'), t('tcActual'), t('tcEvidence'), t('environment'), t('tester'), t('tcExecutedAt'), t('tcDefect')];
    const data = filtered().map((x) => [x.id, x.criterion, x.title, t('imp_' + (x.severity || 'moderate')), t('tcs_' + x.status), x.url, x.project, x.release, x.preconditions,
      (x.steps || []).map((s, i) => `${i + 1}. ${s}`).join('\n'), x.expected, x.actual,
      (x.evidence || []).map((e) => e.file ? location.origin + '/evidence/' + e.file : e.text).join('\n'), x.environment, x.tester, x.executedAt ? App.fmtDate(x.executedAt) : '', x.defect]);
    App.download('wcag-casi-di-test.csv', App.toCsv([head, ...data]), 'text/csv;charset=utf-8');
  });

  App.route('tests', { show: (param) => load(param) });
  App.onLang(() => { if (App.current === 'tests') { fillFilters(); renderList(); if (current) renderDetail(); } });
})();
