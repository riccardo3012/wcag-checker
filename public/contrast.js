'use strict';

/* Verificatore di contrasto con suggerimenti e export di variabili CSS. */
(() => {
  const { $, esc, t, store } = App;
  const LEVELS = [
    { key: 'aaNormal', level: 'AA', min: 4.5 },
    { key: 'aaLarge', level: 'AA', min: 3 },
    { key: 'aaaNormal', level: 'AAA', min: 7 },
    { key: 'aaaLarge', level: 'AAA', min: 4.5 },
    { key: 'nonText', level: 'AA', min: 3 },
  ];
  let fg = Color.parse('#777777'), bg = Color.parse('#ffffff');

  function sync(from) {
    if (from !== 'text') { $('#cc-fg').value = Color.hex(fg); $('#cc-bg').value = Color.hex(bg); }
    $('#cc-fg-pick').value = Color.hex(fg);
    $('#cc-bg-pick').value = Color.hex(bg);
    render();
  }

  function render() {
    const r = Color.ratio(fg, bg);
    $('#cc-ratio').textContent = `${r.toFixed(2)}:1`;
    $('#cc-checks').innerHTML = LEVELS.map((l) => {
      const ok = r >= l.min;
      return `<li class="${ok ? 'pass' : 'fail'}"><span class="badge ${ok ? 'ok' : 'critical'}">${ok ? '✓ ' + esc(t('ccPass')) : '✕ ' + esc(t('ccFail'))}</span> ${esc(l.level)} · ${esc(t('cc_' + l.key))} ${l.min}:1</li>`;
    }).join('');
    const pv = $('#cc-preview');
    pv.style.color = Color.hex(fg);
    pv.style.background = Color.hex(bg);

    const sugg = [];
    for (const target of [4.5, 3, 7]) {
      const f = Color.nearest(fg, bg, target);
      const b = Color.nearest(bg, fg, target);
      sugg.push({ target, f, b });
    }
    $('#cc-suggestions').innerHTML = `<div class="table-wrap"><table class="data">
      <thead><tr><th scope="col">${esc(t('ccTarget'))}</th><th scope="col">${esc(t('ccSuggestFg'))}</th><th scope="col">${esc(t('ccSuggestBg'))}</th></tr></thead>
      <tbody>${sugg.map((s) => `<tr><th scope="row">${s.target}:1 <span class="muted small">(${esc(s.target === 4.5 ? t('cc_aaNormal') + ' AA / ' + t('cc_aaaLarge') + ' AAA' : s.target === 3 ? t('cc_aaLarge') + ' AA' : t('cc_aaaNormal') + ' AAA')})</span></th>
        ${[['f', 'fg'], ['b', 'bg']].map(([k, which]) => { const c = s[k]; return `<td>${c ? `<span class="sw" style="background:${c.hex}"></span> <code>${c.hex}</code> · ${c.ratio.toFixed(2)}:1 · ΔE ${c.deltaE.toFixed(1)}
          ${c.deltaE > 0 ? `<button type="button" class="small secondary" data-apply="${which}|${c.hex}">${esc(t('apply'))}<span class="sr"> ${c.hex}</span></button>` : `<span class="muted small">${esc(t('ccAlreadyOk'))}</span>`}` : '—'}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div>
      <p class="hint">${esc(t('ccDeltaHint'))}</p>`;
    renderReport();
    renderCss();
  }

  // Problemi di contrasto dell'ultima scansione
  let reportItems = [];
  function renderReport() {
    reportItems = (store.get('wcag-last-report-contrast', []) || []).filter((x) => x.contrast);
    const box = $('#cc-report');
    if (!reportItems.length) { box.innerHTML = `<p class="muted">${esc(t('ccNoReport'))}</p>`; return; }
    box.innerHTML = `<div class="table-wrap"><table class="data">
      <thead><tr><th scope="col">${esc(t('element'))}</th><th scope="col">${esc(t('ccRatio'))}</th><th scope="col">${esc(t('ccText'))} / ${esc(t('ccBg'))}</th><th scope="col">${esc(t('ccSuggestFg'))}</th><th scope="col">${esc(t('actions'))}</th></tr></thead>
      <tbody>${reportItems.map((x, i) => {
        const c = x.contrast;
        const f = Color.parse(c.fg), b = Color.parse(c.bg);
        const s = f && b ? Color.nearest(f, b, parseFloat(c.expected) || 4.5) : null;
        x.suggest = s;
        return `<tr><th scope="row"><code>${esc(x.selector)}</code></th><td>${esc(c.ratio)}:1 / ${esc(c.expected)}</td>
          <td><span class="sw" style="background:${esc(c.fg)}"></span><code>${esc(c.fg)}</code> <span class="sw" style="background:${esc(c.bg)}"></span><code>${esc(c.bg)}</code></td>
          <td>${s ? `<span class="sw" style="background:${s.hex}"></span><code>${s.hex}</code>` : '—'}</td>
          <td><button type="button" class="small secondary" data-load="${i}">${esc(t('ccLoad'))}<span class="sr"> ${esc(x.selector)}</span></button></td></tr>`;
      }).join('')}</tbody></table></div>`;
  }

  function renderCss() {
    const lines = [':root {', `  /* ${t('ccCssCurrent')} */`, `  --color-text: ${Color.hex(fg)};`, `  --color-background: ${Color.hex(bg)};`];
    const aa = Color.nearest(fg, bg, 4.5), aaa = Color.nearest(fg, bg, 7), large = Color.nearest(fg, bg, 3);
    lines.push(`  /* ${t('ccCssSuggested')} */`);
    if (aa) lines.push(`  --color-text-aa: ${aa.hex}; /* ${aa.ratio.toFixed(2)}:1 */`);
    if (large) lines.push(`  --color-text-large-aa: ${large.hex}; /* ${large.ratio.toFixed(2)}:1 */`);
    if (aaa) lines.push(`  --color-text-aaa: ${aaa.hex}; /* ${aaa.ratio.toFixed(2)}:1 */`);
    const seen = new Set();
    const fromReport = reportItems.filter((x) => x.suggest && !seen.has(x.contrast.fg + x.contrast.bg) && seen.add(x.contrast.fg + x.contrast.bg));
    if (fromReport.length) {
      lines.push(`  /* ${t('ccCssReport')} */`);
      fromReport.forEach((x, i) => lines.push(`  --a11y-fix-${i + 1}: ${x.suggest.hex}; /* ${t('ccWas')} ${x.contrast.fg} ${t('ccOn')} ${x.contrast.bg}, ${x.contrast.ratio} → ${x.suggest.ratio.toFixed(2)}:1 */`));
    }
    lines.push('}');
    $('#cc-css').value = lines.join('\n');
  }

  ['fg', 'bg'].forEach((k) => {
    $(`#cc-${k}`).addEventListener('input', (e) => {
      const c = Color.parse(e.target.value);
      e.target.setAttribute('aria-invalid', c ? 'false' : 'true');
      if (!c) return;
      if (k === 'fg') fg = c; else bg = c;
      sync('text');
    });
    $(`#cc-${k}-pick`).addEventListener('input', (e) => { const c = Color.parse(e.target.value); if (k === 'fg') fg = c; else bg = c; sync(); });
  });
  $('#cc-swap').addEventListener('click', () => { [fg, bg] = [bg, fg]; sync(); });
  $('#view-contrast').addEventListener('click', async (e) => {
    const a = e.target.closest('[data-apply]');
    if (a) { const [w, h] = a.dataset.apply.split('|'); if (w === 'fg') fg = Color.parse(h); else bg = Color.parse(h); sync(); App.toast(t('ccApplied', h)); }
    const l = e.target.closest('[data-load]');
    if (l) { const x = reportItems[Number(l.dataset.load)]; fg = Color.parse(x.contrast.fg); bg = Color.parse(x.contrast.bg); sync(); $('#cc-ratio').scrollIntoView({ block: 'center' }); }
  });
  $('#cc-copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText($('#cc-css').value); App.toast(t('copied')); } catch { $('#cc-css').select(); document.execCommand('copy'); } });
  $('#cc-dl').addEventListener('click', () => App.download('colori-accessibili.css', $('#cc-css').value + '\n', 'text/css'));

  App.route('contrast', {
    show() {
      const pre = store.get('wcag-cc', null);
      if (pre) { fg = Color.parse(pre.fg) || fg; bg = Color.parse(pre.bg) || bg; store.set('wcag-cc', null); }
      sync();
    },
  });
  App.onLang(() => { if (App.current === 'contrast') render(); });
})();
