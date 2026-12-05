'use strict';

/* Grafici SVG/HTML accessibili condivisi (ciambella, linee, barre impilate). */
(() => {
  const { esc, t } = App;

  // Ciambella con legenda-tabella. data: [{label, value, slot (1-4) | cls}]
  App.renderDonut = (el, data, { aria, unit, head }) => {
    const total = data.reduce((a, b) => a + b.value, 0);
    if (!total) { el.innerHTML = `<p class="chart-empty">${esc(t('noData'))}</p>`; return; }
    const R = 70, SW = 34, C = 2 * Math.PI * R;
    const nonZero = data.filter((d) => d.value > 0).length;
    const GAP = nonZero > 1 ? 2 : 0;
    let offset = 0;
    const arcs = data.filter((d) => d.value > 0).map((d) => {
      const len = (d.value / total) * C;
      const dash = Math.max(0.5, len - GAP);
      const arc = `<circle class="slice ${d.cls || 's' + d.slot}" r="${R}" cx="100" cy="100" fill="none" stroke-width="${SW}"
        stroke-dasharray="${dash} ${C - dash}" stroke-dashoffset="${-offset}" transform="rotate(-90 100 100)">
        <title>${esc(d.label)}: ${d.value} (${Math.round((d.value / total) * 100)}%)</title></circle>`;
      offset += len;
      return arc;
    }).join('');
    el.innerHTML = `<div class="pie-wrap">
      <svg viewBox="0 0 200 200" class="pie" role="img" aria-label="${esc(aria)}">${arcs}
        <text x="100" y="98" text-anchor="middle" class="pie-total">${total}</text>
        <text x="100" y="118" text-anchor="middle" class="pie-total-l">${esc(String(unit).toLowerCase())}</text></svg>
      <table class="pie-legend">
        <thead><tr><th scope="col">${esc(head)}</th><th scope="col">${esc(unit)}</th><th scope="col">${esc(t('chartShare'))}</th></tr></thead>
        <tbody>${data.map((d) => `<tr><th scope="row"><span class="swatch ${d.cls || 's' + d.slot}" aria-hidden="true"></span>${esc(d.label)}</th>
          <td>${d.value}</td><td>${Math.round((d.value / total) * 100)}%</td></tr>`).join('')}</tbody>
      </table></div>`;
  };

  // Grafico a linee (una sola scala). series: [{label, slot, values:[number]}], labels: [string]
  App.renderLine = (el, { labels, series, aria }) => {
    if (!labels.length) { el.innerHTML = `<p class="chart-empty">${esc(t('noData'))}</p>`; return; }
    const W = 640, H = 220, P = { l: 40, r: 16, t: 12, b: 30 };
    const max = Math.max(1, ...series.flatMap((s) => s.values));
    const nice = Math.ceil(max / 5) * 5 || 5;
    const x = (i) => P.l + (labels.length === 1 ? (W - P.l - P.r) / 2 : (i * (W - P.l - P.r)) / (labels.length - 1));
    const y = (v) => H - P.b - (v / nice) * (H - P.t - P.b);
    const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => `<line class="grid" x1="${P.l}" x2="${W - P.r}" y1="${y(nice * f)}" y2="${y(nice * f)}"/><text class="axis" x="${P.l - 6}" y="${y(nice * f) + 4}" text-anchor="end">${Math.round(nice * f)}</text>`).join('');
    const step = Math.ceil(labels.length / 8);
    const xl = labels.map((l, i) => (i % step === 0 || i === labels.length - 1 ? `<text class="axis" x="${x(i)}" y="${H - 8}" text-anchor="middle">${esc(l)}</text>` : '')).join('');
    const lines = series.map((s) => `<polyline class="line s${s.slot}" fill="none" points="${s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')}"/>` +
      s.values.map((v, i) => `<circle class="dot s${s.slot}" cx="${x(i)}" cy="${y(v)}" r="4"><title>${esc(s.label)} – ${esc(labels[i])}: ${v}</title></circle>`).join('')).join('');
    el.innerHTML = `<div class="legend-row">${series.map((s) => `<span><span class="swatch s${s.slot}" aria-hidden="true"></span>${esc(s.label)}</span>`).join('')}</div>
      <svg viewBox="0 0 ${W} ${H}" class="line-chart" role="img" aria-label="${esc(aria)}">${grid}${xl}${lines}</svg>
      <details class="table-toggle"><summary>${esc(t('showTable'))}</summary><div class="table-wrap"><table class="data">
        <thead><tr><th scope="col">${esc(t('date'))}</th>${series.map((s) => `<th scope="col">${esc(s.label)}</th>`).join('')}</tr></thead>
        <tbody>${labels.map((l, i) => `<tr><th scope="row">${esc(l)}</th>${series.map((s) => `<td>${s.values[i]}</td>`).join('')}</tr>`).join('')}</tbody>
      </table></div></details>`;
  };

  // Barra segmentata orizzontale (parte di un tutto). parts: [{label, value, cls}]
  App.renderStack = (el, parts, { aria }) => {
    const total = parts.reduce((a, b) => a + b.value, 0);
    if (!total) { el.innerHTML = `<p class="chart-empty">${esc(t('noData'))}</p>`; return; }
    el.innerHTML = `<div class="stack" role="img" aria-label="${esc(aria)}: ${esc(parts.map((p) => `${p.label} ${p.value}`).join(', '))}">
      ${parts.filter((p) => p.value).map((p) => `<span class="seg ${p.cls}" style="flex:${p.value}" title="${esc(p.label)}: ${p.value}"></span>`).join('')}</div>
      <ul class="stack-legend">${parts.map((p) => `<li><span class="swatch ${p.cls}" aria-hidden="true"></span>${esc(p.label)} <strong>${p.value}</strong> (${Math.round((p.value / total) * 100)}%)</li>`).join('')}</ul>`;
  };
})();
