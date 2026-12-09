'use strict';

/* Verifica guidata: i criteri da controllare a mano, uno alla volta, con passi, risultato automatico ed esito. */
(() => {
  const { $, esc, t, store } = App;
  const { CRITERIA, PRINCIPLES, criteriaFor, versionOf, understanding, stepsFor, levelsOf } = App.data;
  const OUTCOMES = ['pass', 'fail', 'na'];
  const box = $('#guided');

  let report = null;
  let list = [];
  let current = null;
  let filter = 'all';
  let saveTimer = null;

  const draftKey = (r) => 'wcag-checklist:' + (r.pageKey || r.finalUrl) + '|' + r.scannedAt;
  const results = () => (report.checklist = report.checklist || {});

  function autoFor(c) {
    const v = report.violations.filter((r) => r.criteria.includes(c));
    const inc = report.incomplete.filter((r) => r.criteria.includes(c));
    return { violations: v.length, elements: v.reduce((n, r) => n + r.nodes.length, 0), incomplete: inc.length };
  }

  function counts() {
    const res = results();
    const c = { total: list.length, done: 0, pass: 0, fail: 0, na: 0 };
    for (const k of list) { const r = res[k]; if (r && OUTCOMES.includes(r.s)) { c.done++; c[r.s]++; } }
    return c;
  }

  function visible() {
    const res = results();
    if (filter === 'todo') return list.filter((c) => !res[c]);
    if (filter === 'fail') return list.filter((c) => res[c] && res[c].s === 'fail');
    if (filter === 'auto') return list.filter((c) => autoFor(c).violations || autoFor(c).incomplete);
    return list;
  }

  // Salvataggio: bozza nel browser e, se la scansione è nell'archivio, sul server un criterio alla volta
  // (autore e data li assegna il server; gli esiti salvati da altri restano).
  // Ogni modifica resta in coda con il SUO valore finché il server non la conferma: una risposta
  // arrivata nel frattempo non può cancellarla né sostituirla.
  const queues = new WeakMap(); // report → Map(criterio → { value, seq })
  const queue = (r) => { if (!queues.has(r)) queues.set(r, new Map()); return queues.get(r); };
  let seqN = 0;
  let flushing = false;
  let timerReport = null;
  const copy = (e) => (e ? { ...e } : null);
  // baseRev: revisione dell'esito su cui l'utente ha lavorato (0 = nessun esito)
  function persist(c, baseRev) {
    const pending = queue(report);
    if (c) {
      const prev = pending.get(c);
      pending.set(c, { value: copy(results()[c]), seq: ++seqN, baseRev: prev ? prev.baseRev : (baseRev || 0) });
    }
    store.set(draftKey(report), report.checklist);
    if (!report.id || !App.can('editor')) { pending.clear(); return; }
    const r = report;
    if (saveTimer && timerReport !== r) flush(timerReport);
    clearTimeout(saveTimer);
    timerReport = r;
    saveTimer = setTimeout(() => { saveTimer = null; flush(r); }, 600);
  }
  async function flush(r) {
    if (flushing) { setTimeout(() => flush(r), 300); return; }
    flushing = true;
    const pending = queue(r);
    try {
      while (pending.size) {
        const [c, item] = pending.entries().next().value;
        const e = item.value;
        let out;
        try {
          out = await App.api('PUT', `/api/scans/${encodeURIComponent(r.id)}/checklist/${encodeURIComponent(c)}`,
            e ? { s: e.s, note: e.note || '', tc: e.tc, baseRev: item.baseRev } : { s: null, baseRev: item.baseRev });
        } catch (err) {
          if (err.code !== 'checklist_conflict' || !err.data) { App.toast(err.message, 'error'); break; }
          // un collega ha salvato lo stesso criterio nel frattempo: vale il suo esito
          pending.delete(c);
          if (err.data.entry) r.checklist[c] = err.data.entry; else delete r.checklist[c];
          App.toast(t('gdConflict', c), 'error');
          if (r === report && current === c) render(true);
          continue;
        }
        // confermata: tolta dalla coda solo se nel frattempo non è stata modificata di nuovo;
        // altrimenti la modifica successiva parte dalla revisione appena salvata
        const newRev = out.entry ? out.entry.rev || 0 : 0;
        if (pending.get(c) === item) pending.delete(c);
        else if (pending.has(c)) pending.get(c).baseRev = newRev;
        // il modulo aperto su questo criterio mostra il nostro salvataggio: da qui in poi vale la nuova revisione
        if (r === report && shown && shown.c === c) shown.rev = newRev;
        // esiti del server (anche dei colleghi); i criteri ancora in coda mantengono il valore locale
        for (const k of Object.keys(r.checklist)) if (!(k in out.checklist) && !pending.has(k)) delete r.checklist[k];
        for (const [k, v] of Object.entries(out.checklist)) if (!pending.has(k)) r.checklist[k] = v;
      }
    } finally { flushing = false; }
    if (r === report) {
      store.set(draftKey(r), r.checklist);
      const c = counts(); // non ridisegna il modulo: l'utente potrebbe stare scrivendo una nota
      $('#pill-guided').textContent = `${c.done}/${c.total}`;
    }
  }

  function statusText(c) {
    const r = results()[c];
    return r ? t('gd_' + r.s) : t('gdTodo');
  }

  function render(focusCard = false) {
    if (!report) return;
    const c = counts();
    $('#pill-guided').textContent = `${c.done}/${c.total}`;
    const vis = visible();
    if (!current || !list.includes(current)) current = vis[0] || list[0];
    const pct = c.total ? Math.round((c.done / c.total) * 100) : 0;
    box.innerHTML = `
      <div class="gd-top">
        <div class="gd-progress">
          <p id="gd-prog-label">${esc(t('gdProgress', c.done, c.total, c.fail, c.na, versionOf(report.standard) + ' ' + levelsOf(report).join('/')))}</p>
          <div class="meter" role="progressbar" aria-labelledby="gd-prog-label" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span style="width:${pct}%"></span></div>
          ${report.id ? '' : `<p class="hint">${esc(t('gdNotSaved'))}</p>`}
        </div>
        <div class="toolbar">
          <label for="gd-filter">${esc(t('gdShow'))}</label>
          <select id="gd-filter">${['all', 'todo', 'auto', 'fail'].map((f) => `<option value="${f}" ${f === filter ? 'selected' : ''}>${esc(t('gdFilter_' + f))}</option>`).join('')}</select>
          <button type="button" class="secondary" id="gd-csv">${esc(t('downloadCsv'))}</button>
        </div>
      </div>
      <div class="gd-layout">
        <nav class="gd-nav" aria-label="${esc(t('gdListLabel'))}">
          <ol class="gd-list">${vis.map((k) => {
            const r = results()[k];
            const a = autoFor(k);
            return `<li><button type="button" class="gd-item ${r ? 'gd-' + r.s : ''}" data-c="${k}" ${k === current ? 'aria-current="step"' : ''}>
              <span class="gd-num">${k}</span> <span class="gd-name">${esc(CRITERIA[k][App.lang].name)}</span>
              <span class="gd-state">${esc(statusText(k))}${a.violations ? ' · ' + esc(t('gdAutoShort', a.elements)) : ''}</span></button></li>`;
          }).join('') || `<li class="muted">${esc(t('gdEmpty'))}</li>`}</ol>
        </nav>
        ${current ? card(current) : ''}
      </div>
      <details class="gd-summary-box"><summary>${esc(t('gdSummary'))}</summary>${summaryTable()}</details>`;
    if (focusCard) { const h = $('#gd-card-title'); if (h) h.focus(); }
  }

  // Esito mostrato all'apertura del modulo: base di ogni modifica (anche se nel frattempo
  // un salvataggio in background ha aggiornato i dati in memoria con l'esito di un collega).
  let shown = null;
  let touched = false;
  function card(c) {
    const cr = CRITERIA[c];
    const r = results()[c] || {};
    shown = { c, s: r.s || null, note: r.note || '', rev: r.rev || 0 };
    touched = false;
    const a = autoFor(c);
    const idx = list.indexOf(c);
    const auto = a.violations
      ? `<p class="gd-auto auto-fail">${esc(t('gdAutoFail', a.violations, a.elements))} <button type="button" class="link-btn" id="gd-see-issues">${esc(t('gdSeeIssues'))}</button></p>`
      : a.incomplete ? `<p class="gd-auto auto-warn">${esc(t('gdAutoWarn', a.incomplete))}</p>`
        : `<p class="gd-auto auto-none">${esc(t(cr.auto === 'manual' ? 'gdAutoManual' : 'gdAutoNone'))}</p>`;
    return `<section class="gd-card card-box" aria-labelledby="gd-card-title">
      <p class="muted small">${esc(t('gdStep', idx + 1, list.length))} · ${esc(PRINCIPLES[cr.principle].n + '. ' + PRINCIPLES[cr.principle][App.lang])}</p>
      <h3 id="gd-card-title" tabindex="-1">${c} ${esc(cr[App.lang].name)} <span class="level">${cr.level}</span>${cr.since === '2.2' ? ` <span class="badge dyn">${esc(t('gdNew22'))}</span>` : ''}</h3>
      ${auto}
      <h4>${esc(t('gdHow'))}</h4>
      <ol class="gd-steps">${stepsFor(c, App.lang).map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
      <h4>${esc(t('gdExpected'))}</h4>
      <p>${esc(cr[App.lang].check)}</p>
      <p><a href="${esc(understanding(c))}" target="_blank" rel="noopener noreferrer">${esc(t('gdUnderstanding', c))}</a></p>
      <form id="gd-form">
        <fieldset class="seg gd-outcome">
          <legend>${esc(t('gdOutcome'))}</legend>
          ${OUTCOMES.map((o) => `<input type="radio" name="gd-o" id="gd-o-${o}" value="${o}" ${r.s === o ? 'checked' : ''}><label for="gd-o-${o}">${esc(t('gd_' + o))}</label>`).join('')}
        </fieldset>
        <div class="field"><label for="gd-note">${esc(t('gdNote'))}</label><textarea id="gd-note" rows="3">${esc(r.note || '')}</textarea>
          <p class="hint">${esc(t('gdNoteHint'))}</p></div>
        ${r.by ? `<p class="hint">${esc(t('gdBy', r.by, App.fmtDate(r.at)))}</p>` : ''}
        <div class="gd-actions">
          <button type="button" class="secondary" id="gd-prev" ${idx <= 0 ? 'disabled' : ''}>${esc(t('gdPrev'))}</button>
          <button type="submit" id="gd-next">${esc(t(idx >= list.length - 1 ? 'gdSaveLast' : 'gdNext'))}</button>
          ${r.s === 'fail' ? `<button type="button" class="secondary ro-hide" id="gd-tc">${esc(t('gdCreateTc'))}</button>` : ''}
          ${r.s ? `<button type="button" class="secondary" id="gd-clear">${esc(t('gdClear'))}</button>` : ''}
        </div>
      </form>
    </section>`;
  }

  function summaryTable() {
    const res = results();
    return `<div class="table-wrap"><table class="data gd-summary">
      <caption class="sr">${esc(t('gdSummary'))}</caption>
      <thead><tr><th scope="col">${esc(t('criterion'))}</th><th scope="col">${esc(t('level'))}</th><th scope="col">${esc(t('autoResult'))}</th><th scope="col">${esc(t('gdOutcome'))}</th><th scope="col">${esc(t('gdNote'))}</th></tr></thead>
      <tbody>${list.map((c) => {
        const a = autoFor(c);
        const r = res[c];
        return `<tr><th scope="row">${c} ${esc(CRITERIA[c][App.lang].name)}</th><td>${CRITERIA[c].level}</td>
          <td>${esc(a.violations ? t('gdAutoShort', a.elements) : a.incomplete ? t('gdAutoWarnShort') : '—')}</td>
          <td class="${r ? 'gd-cell-' + r.s : ''}">${esc(statusText(c))}</td><td>${esc(r && r.note ? r.note : '')}</td></tr>`;
      }).join('')}</tbody></table></div>`;
  }

  function record(c, outcome, note, baseRev) {
    const res = results();
    const prev = res[c];
    if (!outcome && !note) { delete res[c]; } else {
      res[c] = { s: outcome || (prev && prev.s) || null, note: note.slice(0, 2000), by: App.user ? App.user.name : '', at: new Date().toISOString() };
      if (prev && prev.tc) res[c].tc = prev.tc;
      if (baseRev) res[c].rev = baseRev; // la revisione su cui si basa la modifica, finché il server non risponde
      if (!res[c].s) delete res[c];
    }
    persist(c, baseRev);
  }
  const formValues = () => ({ outcome: (box.querySelector('input[name="gd-o"]:checked') || {}).value || null, note: ($('#gd-note') || {}).value || '' });
  // Salva solo se l'utente ha davvero cambiato esito o nota rispetto a quanto mostrato:
  // spostarsi tra i criteri non deve riscrivere (e firmare) l'esito di un collega.
  // Si confronta con quanto MOSTRATO all'apertura (non con i dati in memoria) e solo dopo un
  // intervento dell'utente sul modulo.
  const baseFor = (c) => (shown && shown.c === c ? shown.rev : ((results()[c] || {}).rev || 0));
  const saveCurrent = () => {
    if (!current || !touched || !shown || shown.c !== current) return;
    const v = formValues();
    if (v.outcome !== shown.s || v.note !== shown.note) record(current, v.outcome, v.note, shown.rev);
    touched = false;
  };
  box.addEventListener('input', (e) => { if (e.target.id === 'gd-note') touched = true; });

  box.addEventListener('click', async (e) => {
    const item = e.target.closest('.gd-item');
    if (item) { saveCurrent(); current = item.dataset.c; render(true); return; }
    if (e.target.id === 'gd-prev') { saveCurrent(); current = list[Math.max(0, list.indexOf(current) - 1)]; render(true); }
    if (e.target.id === 'gd-clear') { const base = baseFor(current); delete results()[current]; persist(current, base); render(true); }
    if (e.target.id === 'gd-see-issues') {
      App.selectReportTab('tab-issues');
      const g = document.querySelector('input[name="group"][value="criterion"]');
      if (g && !g.checked) { g.checked = true; g.dispatchEvent(new Event('change')); }
    }
    if (e.target.id === 'gd-csv') exportCsv();
    if (e.target.id === 'gd-tc') createTestCase(e.target);
  });
  box.addEventListener('change', (e) => {
    if (e.target.id === 'gd-filter') { saveCurrent(); filter = e.target.value; current = visible()[0] || current; render(); $('#gd-filter').focus(); }
    if (e.target.name === 'gd-o') { record(current, e.target.value, ($('#gd-note') || {}).value || '', baseFor(current)); const id = e.target.id; render(); $('#' + id).focus(); }
  });
  box.addEventListener('submit', (e) => {
    e.preventDefault();
    saveCurrent();
    const order = list;
    const i = order.indexOf(current);
    // passa al prossimo criterio non ancora verificato (o al successivo)
    const next = order.slice(i + 1).find((c) => !results()[c]) || order[i + 1];
    if (next) current = next;
    render(true);
    if (!next) App.toast(t('saved'));
  });

  async function createTestCase(btn) {
    const r = results()[current];
    const cr = CRITERIA[current];
    btn.disabled = true;
    try {
      const tc = await App.api('POST', '/api/testcases', {
        criterion: current, title: `${current} ${cr[App.lang].name}`, url: report.finalUrl, project: report.project || App.lastScope().project,
        release: report.release || App.lastScope().release, status: 'fail', actual: r.note || '', expected: cr[App.lang].check,
        steps: [(App.lang === 'en' ? 'Open ' : 'Apri ') + report.finalUrl, ...stepsFor(current, App.lang)], tester: App.user ? App.user.name : '',
        executedAt: new Date().toISOString(), severity: cr.level === 'A' ? 'serious' : 'moderate',
      });
      r.tc = tc.id;
      persist(current, baseFor(current));
      App.toast(t('gdTcCreated', tc.id));
      App.reloadPageTests();
    } catch (e) { App.toast(e.message, 'error'); } finally { btn.disabled = false; }
  }

  function exportCsv() {
    saveCurrent();
    const res = results();
    const rows = [[t('criterion'), t('gdName'), t('level'), t('autoResult'), t('gdOutcome'), t('gdNote'), t('tester'), t('date')]];
    for (const c of list) {
      const a = autoFor(c);
      const r = res[c] || {};
      rows.push([c, CRITERIA[c][App.lang].name, CRITERIA[c].level, a.violations ? t('gdAutoShort', a.elements) : a.incomplete ? t('gdAutoWarnShort') : '', statusText(c), r.note || '', r.by || '', r.at ? App.fmtDate(r.at) : '']);
    }
    let host = 'pagina';
    try { host = new URL(report.finalUrl).hostname; } catch { /* ok */ }
    App.download(`wcag-verifica-guidata-${host}-${String(report.scannedAt).slice(0, 10)}.csv`, App.toCsv(rows), 'text/csv;charset=utf-8');
  }

  // Nuovo report (o cambio lingua): ricarica criteri ed esiti
  App.reportHooks.push((r) => {
    if (r !== report) {
      if (report && queues.has(report) && queue(report).size) { clearTimeout(saveTimer); saveTimer = null; flush(report); }
      report = r;
      current = null;
      filter = 'all';
      // esiti salvati con la scansione, oppure bozza di questo browser
      if (!r.checklist || !Object.keys(r.checklist).length) r.checklist = store.get(draftKey(r), null) || r.checklist || {};
    }
    list = criteriaFor(versionOf(r.standard), levelsOf(r));
    render();
  });
})();
