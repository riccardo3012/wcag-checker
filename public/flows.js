'use strict';

/* User flow: registrazione su browser remoto, salvataggio, riproduzione e risultati dei checkpoint. */
(() => {
  const { $, esc, t } = App;
  const KEYS = ['Tab', 'Shift+Tab', 'Enter', 'Escape', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
  let session = null; // stato restituito dal server
  let busy = false;
  let flows = [];

  $('#rec-device').innerHTML = ['desktop', 'mobile', 'tablet'].map((d) => `<option value="${d}">${esc(t('dev_' + d))}</option>`).join('');

  function stepText(s) {
    switch (s.type) {
      case 'goto': return t('st_goto', s.url);
      case 'click': return t('st_click', s.label || s.selector || `${s.x},${s.y}`);
      case 'fill': return t('st_fill', s.selector, s.secret ? '••••' : s.value);
      case 'press': return t('st_press', s.key);
      case 'scroll': return t('st_scroll', s.dy);
      case 'wait': return t('st_wait', s.ms);
      case 'checkpoint': return t('st_checkpoint', s.name);
      default: return s.type;
    }
  }

  // --- Registrazione -------------------------------------------------------------
  $('#rec-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = $('#rec-url').value.trim();
    if (!url) return;
    $('#rec-start').disabled = true;
    try {
      session = await App.api('POST', '/api/recorder', { url, env: { device: $('#rec-device').value } });
      renderLive();
      $('#rec-live').hidden = false;
      $('#rec-shot').focus();
    } catch (err) { App.toast(err.message, 'error'); }
    finally { $('#rec-start').disabled = false; }
  });

  function renderLive() {
    const s = session;
    $('#rec-live').innerHTML = `
      <div class="rec-layout">
        <div class="rec-screen">
          <p class="rec-url"><span class="rec-dot" aria-hidden="true"></span> ${esc(t('recording'))}: <span>${esc(s.url)}</span></p>
          <button type="button" id="rec-shot" class="shot-btn" aria-describedby="rec-shot-h">
            <img src="data:image/jpeg;base64,${s.shot}" alt="${esc(t('recShotAlt', s.title || s.url))}" width="${s.viewport.width}" height="${s.viewport.height}">
          </button>
          <p id="rec-shot-h" class="hint">${esc(t('recShotHint'))}</p>
          <p id="rec-status" class="status" role="status" aria-live="polite"></p>
        </div>
        <div class="rec-side">
          <fieldset><legend>${esc(t('recActions'))}</legend>
            <div class="field"><label for="rec-sel">${esc(t('recClickSel'))}</label>
              <div class="row"><input id="rec-sel" type="text" spellcheck="false" placeholder="#login button"><button type="button" class="small" data-act="clicksel">${esc(t('recClick'))}</button></div></div>
            <div class="field"><label for="rec-text">${esc(t('recType'))}</label>
              <div class="row"><input id="rec-text" type="text" autocomplete="off"><button type="button" class="small" data-act="type">${esc(t('recTypeBtn'))}</button></div></div>
            <div class="keys" role="group" aria-label="${esc(t('recKeys'))}">${KEYS.map((k) => `<button type="button" class="small secondary" data-key="${k}">${esc(t('key_' + k))}</button>`).join('')}</div>
            <div class="row wrap-row">
              <button type="button" class="small secondary" data-act="scrollUp">${esc(t('scrollUp'))}</button>
              <button type="button" class="small secondary" data-act="scrollDown">${esc(t('scrollDown'))}</button>
              <button type="button" class="small secondary" data-act="wait">${esc(t('wait1s'))}</button>
            </div>
            <div class="field"><label for="rec-goto">${esc(t('recGoto'))}</label>
              <div class="row"><input id="rec-goto" type="url"><button type="button" class="small secondary" data-act="goto">${esc(t('go'))}</button></div></div>
          </fieldset>
          <fieldset class="cp-box"><legend>${esc(t('checkpoint'))}</legend>
            <div class="row"><label for="rec-cp" class="sr">${esc(t('cpName'))}</label><input id="rec-cp" type="text" placeholder="${esc(t('cpNamePh'))}">
            <button type="button" data-act="checkpoint">${esc(t('cpAdd'))}</button></div>
            <p class="hint">${esc(t('cpHint'))}</p>
          </fieldset>
          <h3>${esc(t('recSteps'))} (${s.steps.length})</h3>
          <ol class="step-list">${s.steps.map((st, i) => {
            const cpIdx = s.checkpoints.findIndex((c) => c.stepIndex === i);
            const cp = cpIdx >= 0 ? s.checkpoints[cpIdx] : null;
            return `<li class="${st.type === 'checkpoint' ? 'cp' : ''}">${esc(stepText(st))}
              ${cp ? `<span class="cp-res">${cp.rules ? App.badge('serious', t('nRules', cp.rules)) : App.badge('ok', t('noIssuesShort'))}
                ${cp.dynamic.length ? App.badge('dyn', t('dynFound', cp.dynamic.length)) : ''}
                <button type="button" class="link-btn" data-cp="${cpIdx}">${esc(t('openReport'))}</button></span>` : ''}</li>`;
          }).join('')}</ol>
          <div class="row wrap-row">
            <button type="button" class="secondary small" data-act="undo">${esc(t('undoStep'))}</button>
            <button type="button" data-act="save">${esc(t('saveFlow'))}</button>
            <button type="button" class="secondary small danger" data-act="discard">${esc(t('discard'))}</button>
          </div>
        </div>
      </div>`;
  }

  async function act(body, msg) {
    if (busy || !session) return;
    busy = true;
    const st = $('#rec-status');
    if (st) st.innerHTML = `<span class="spinner" aria-hidden="true"></span>${esc(t('working'))}`;
    const focusId = document.activeElement && document.activeElement.id;
    const focusAct = document.activeElement && (document.activeElement.dataset.act || document.activeElement.dataset.key);
    try {
      session = await App.api('POST', `/api/recorder/${session.id}/action`, body);
      renderLive();
      const last = session.steps[session.steps.length - 1];
      $('#rec-status').textContent = msg || (last ? t('done_') + ' ' + stepText(last) : '');
    } catch (err) {
      if (err.code === 'session_expired') { session = null; $('#rec-live').hidden = true; }
      App.toast(err.message, 'error');
      if ($('#rec-status')) $('#rec-status').textContent = err.message;
    } finally {
      busy = false;
      const back = (focusId && document.getElementById(focusId)) || (focusAct && $(`[data-act="${focusAct}"], [data-key="${focusAct}"]`, $('#rec-live')));
      if (back) back.focus();
    }
  }

  $('#rec-live').addEventListener('click', async (e) => {
    const shot = e.target.closest('#rec-shot');
    if (shot && e.target.tagName === 'IMG') {
      const img = e.target;
      const r = img.getBoundingClientRect();
      const x = Math.round(((e.clientX - r.left) / r.width) * session.viewport.width);
      const y = Math.round(((e.clientY - r.top) / r.height) * session.viewport.height);
      act({ type: 'click', x, y });
      return;
    }
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.key) return act({ type: 'press', key: b.dataset.key });
    if (b.dataset.cp !== undefined) {
      const cp = await App.api('GET', `/api/recorder/${session.id}/checkpoint/${b.dataset.cp}`);
      App.Scan.load(cp.report, { kind: 'flow', label: t('fromCheckpoint', cp.name) });
      App.go('scan');
      return;
    }
    switch (b.dataset.act) {
      case 'clicksel': { const v = $('#rec-sel').value.trim(); if (v) act({ type: 'click', selector: v }); break; }
      case 'type': act({ type: 'type', text: $('#rec-text').value }); break;
      case 'scrollUp': act({ type: 'scroll', dy: -500 }); break;
      case 'scrollDown': act({ type: 'scroll', dy: 500 }); break;
      case 'wait': act({ type: 'wait', ms: 1000 }); break;
      case 'goto': { const v = $('#rec-goto').value.trim(); if (v) act({ type: 'goto', url: v }); break; }
      case 'checkpoint': act({ type: 'checkpoint', name: $('#rec-cp').value.trim() || undefined }, t('cpDone')); break;
      case 'undo': act({ type: 'undo' }, t('undone')); break;
      case 'save': {
        const v = await App.formDialog({ title: t('saveFlow'), fields: [{ name: 'name', label: t('flowName'), required: true, value: session.title || '' }, ...App.scopeFields()] });
        if (!v) return;
        App.saveScope(v);
        try {
          await App.api('POST', '/api/flows', { ...v, steps: session.steps, env: { device: $('#rec-device').value } });
          await App.api('DELETE', `/api/recorder/${session.id}`).catch(() => {});
          session = null;
          $('#rec-live').hidden = true;
          App.toast(t('flowSaved'));
          App.loadProjects();
          loadFlows();
        } catch (err) { App.toast(err.message, 'error'); }
        break;
      }
      case 'discard':
        if (!(await App.confirm(t('confirmDiscard')))) return;
        await App.api('DELETE', `/api/recorder/${session.id}`).catch(() => {});
        session = null;
        $('#rec-live').hidden = true;
        $('#rec-url').focus();
        break;
      default:
    }
  });
  $('#rec-live').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const map = { 'rec-text': 'type', 'rec-sel': 'clicksel', 'rec-goto': 'goto', 'rec-cp': 'checkpoint' };
    if (map[e.target.id]) { e.preventDefault(); $(`[data-act="${map[e.target.id]}"]`, $('#rec-live')).click(); }
  });

  // --- Flussi salvati -------------------------------------------------------------
  async function loadFlows() {
    try { flows = await App.api('GET', '/api/flows'); } catch { flows = []; }
    const box = $('#flow-list');
    if (!flows.length) { box.innerHTML = `<p class="empty">${esc(t('flowsEmpty'))}</p>`; return; }
    box.innerHTML = `<div class="table-wrap"><table class="data">
      <thead><tr><th scope="col">${esc(t('flowName'))}</th><th scope="col">${esc(t('project'))} / ${esc(t('release'))}</th><th scope="col">${esc(t('recSteps'))}</th><th scope="col">${esc(t('lastRun'))}</th><th scope="col">${esc(t('actions'))}</th></tr></thead>
      <tbody>${flows.map((f) => `<tr>
        <th scope="row">${esc(f.name)}<br><span class="muted small">${esc(f.startUrl)}</span></th>
        <td>${esc(f.project || '—')}${f.release ? ' / ' + esc(f.release) : ''}</td>
        <td>${f.steps} · ${esc(t('nCheckpoints', f.checkpoints))}</td>
        <td>${f.lastRun ? `${App.badge(f.lastRun.status === 'passed' ? 'ok' : f.lastRun.status === 'error' ? 'critical' : 'serious', t('run_' + f.lastRun.status))} ${esc(App.fmtDate(f.lastRun.runAt))}<br><span class="muted small">${esc(t('nRules', f.lastRun.totals.rules))}</span>` : '—'}</td>
        <td class="nowrap"><button type="button" class="small" data-run="${esc(f.id)}">${esc(t('runFlow'))}</button>
          ${f.lastRun ? `<button type="button" class="small secondary" data-results="${esc(f.lastRun.id)}">${esc(t('results'))}</button>` : ''}
          <button type="button" class="small secondary" data-steps="${esc(f.id)}">${esc(t('recSteps'))}</button>
          <button type="button" class="small secondary danger" data-del="${esc(f.id)}">${esc(t('delete'))}<span class="sr"> ${esc(f.name)}</span></button></td>
      </tr>`).join('')}</tbody></table></div>`;
  }

  $('#flow-list').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.run) {
      const box = $('#flow-run');
      box.hidden = false;
      box.innerHTML = `<p class="status" role="status"><span class="spinner" aria-hidden="true"></span><span id="run-prog">${esc(t('running'))}</span></p>`;
      b.disabled = true;
      try {
        const { jobId } = await App.api('POST', `/api/flows/${b.dataset.run}/run`);
        const res = await App.waitJob(jobId, (j) => { const p = $('#run-prog'); if (p && j.total) p.textContent = t('runProgress', j.done, j.total); });
        await showRun(res.runId);
        loadFlows();
      } catch (err) { box.innerHTML = `<p class="error">${esc(err.message)}</p>`; }
      finally { b.disabled = false; }
    } else if (b.dataset.results) {
      showRun(b.dataset.results);
    } else if (b.dataset.steps) {
      editSteps(b.dataset.steps);
    } else if (b.dataset.del) {
      if (!(await App.confirm(t('confirmDelete')))) return;
      await App.api('DELETE', '/api/flows/' + b.dataset.del);
      loadFlows();
    }
  });

  let currentRun = null;
  async function showRun(runId) {
    const run = await App.api('GET', '/api/runs/' + runId);
    currentRun = run;
    const box = $('#flow-run');
    box.hidden = false;
    const flow = await App.api('GET', '/api/flows/' + run.flowId).catch(() => null);
    box.innerHTML = `<h2 id="run-title" tabindex="-1">${esc(t('runOf', run.flowName))} – ${esc(App.fmtDate(run.runAt))}</h2>
      <p>${App.badge(run.status === 'passed' ? 'ok' : run.status === 'error' ? 'critical' : 'serious', t('run_' + run.status))}
        ${esc(t('nCheckpoints', run.totals.checkpoints))} · ${esc(t('nRules', run.totals.rules))} · ${esc(t('chartElements'))}: ${run.totals.elements}</p>
      ${run.steps.filter((s) => !s.ok).map((s) => `<p class="error">${esc(t('stepFailed', s.index + 1))}: ${esc(flow ? stepText(flow.steps[s.index]) : s.type)} – ${esc(App.errorText(s.error, s.detail))}</p>`).join('')}
      <ol class="cp-timeline">${run.checkpoints.map((cp, i) => {
        const dyn = cp.report.violations.filter((v) => v.custom);
        const n = cp.report.violations.reduce((a, v) => a + v.nodes.length, 0);
        return `<li class="${n ? 'has-issues' : 'clean'}">
          <h3>${esc(cp.name)}</h3>
          <p>${n ? `${App.badge('serious', t('nRules', cp.report.violations.length))} ${esc(t('chartElements'))}: ${n}` : App.badge('ok', t('noIssuesShort'))}</p>
          ${dyn.length ? `<ul class="dyn-list">${dyn.map((v) => `<li>${App.badge('dyn', t('dynamicCheck'))} <strong>${esc((v.text[App.lang] || v.text.en).title)}</strong> – ${esc(v.nodes[0].summary[App.lang] || '')}</li>`).join('')}</ul>` : ''}
          <button type="button" class="small secondary" data-run-cp="${i}">${esc(t('openReport'))}</button>
        </li>`;
      }).join('')}</ol>`;
    $('#run-title').focus();
  }
  $('#flow-run').addEventListener('click', (e) => {
    const b = e.target.closest('[data-run-cp]');
    if (!b || !currentRun) return;
    const cp = currentRun.checkpoints[Number(b.dataset.runCp)];
    App.Scan.load({ ...cp.report, scannedAt: currentRun.runAt }, { kind: 'flow', label: t('fromRun', currentRun.flowName, cp.name) });
    App.go('scan');
  });

  async function editSteps(id) {
    const f = await App.api('GET', '/api/flows/' + id);
    const box = $('#flow-run');
    box.hidden = false;
    const render = () => {
      box.innerHTML = `<h2 id="fe-title" tabindex="-1">${esc(t('editSteps', f.name))}</h2>
        <p class="hint">${esc(t('editStepsHint'))}</p>
        <ol class="step-list editable">${f.steps.map((s, i) => `<li><span>${esc(stepText(s))}</span>
          ${s.type === 'fill' ? `<label class="sr" for="fe-v-${i}">${esc(t('value'))}</label><input id="fe-v-${i}" data-val="${i}" value="${esc(s.value || '')}" type="${s.secret ? 'password' : 'text'}">` : ''}
          ${s.type === 'checkpoint' ? `<label class="sr" for="fe-n-${i}">${esc(t('cpName'))}</label><input id="fe-n-${i}" data-name="${i}" value="${esc(s.name || '')}">` : ''}
          ${i > 0 ? `<button type="button" class="small secondary danger" data-rm="${i}">${esc(t('remove'))}<span class="sr"> ${esc(t('stepN', i + 1))}</span></button>` : ''}</li>`).join('')}</ol>
        <div class="row wrap-row"><button type="button" class="small secondary" id="fe-addcp">${esc(t('cpAddEnd'))}</button>
          <button type="button" id="fe-save">${esc(t('save'))}</button></div>`;
    };
    render();
    $('#fe-title').focus();
    box.onclick = async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.rm) { f.steps.splice(Number(b.dataset.rm), 1); render(); }
      if (b.id === 'fe-addcp') { f.steps.push({ type: 'checkpoint', name: `Checkpoint ${f.steps.filter((s) => s.type === 'checkpoint').length + 1}` }); render(); }
      if (b.id === 'fe-save') {
        box.querySelectorAll('[data-val]').forEach((i) => { f.steps[i.dataset.val].value = i.value; });
        box.querySelectorAll('[data-name]').forEach((i) => { f.steps[i.dataset.name].name = i.value; });
        await App.api('PUT', '/api/flows/' + id, { steps: f.steps });
        App.toast(t('flowSaved'));
        box.onclick = null;
        loadFlows();
        box.hidden = true;
      }
    };
  }

  App.route('flows', {
    show() {
      loadFlows();
      if (!$('#rec-url').value) $('#rec-url').value = location.origin + '/demo-site/';
    },
  });
  App.onLang(() => {
    $('#rec-device').innerHTML = ['desktop', 'mobile', 'tablet'].map((d) => `<option value="${d}">${esc(t('dev_' + d))}</option>`).join('');
    if (session) renderLive();
    if (App.current === 'flows') loadFlows();
  });
})();
