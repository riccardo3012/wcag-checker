'use strict';

/* Calcoli di colore: contrasto WCAG e ricerca del colore accessibile più vicino (in OKLCH). */
(() => {
  function parse(input) {
    let s = String(input || '').trim().toLowerCase();
    let m = /^#?([0-9a-f]{3})$/.exec(s);
    if (m) s = '#' + m[1].split('').map((c) => c + c).join('');
    m = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/.exec(s);
    if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
    m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(s);
    if (m) return [m[1], m[2], m[3]].map((x) => Math.min(255, Number(x)));
    return null;
  }
  const hex = (rgb) => '#' + rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const delin = (c) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  const luminance = (rgb) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  function ratio(a, b) {
    const l1 = luminance(a), l2 = luminance(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  // sRGB <-> OKLab
  function toOklab(rgb) {
    const [r, g, b] = rgb.map(lin);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  }
  function fromOklab([L, a, b]) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  }
  // Riporta nel gamut sRGB riducendo la croma
  function oklchToRgb(L, C, h) {
    for (let c = C; c >= 0; c -= 0.005) {
      const lr = fromOklab([L, c * Math.cos(h), c * Math.sin(h)]);
      if (lr.every((v) => v >= -0.0005 && v <= 1.0005)) return lr.map((v) => delin(Math.max(0, Math.min(1, v))));
    }
    return fromOklab([L, 0, 0]).map((v) => delin(Math.max(0, Math.min(1, v))));
  }
  const deltaE = (a, b) => { const x = toOklab(a), y = toOklab(b); return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) * 100; };

  /**
   * Colore più vicino a `color` (stessa tinta) che raggiunge `target` contro `against`.
   * Cerca schiarendo e scurendo e restituisce l'opzione con la minima differenza percettiva.
   */
  function nearest(color, against, target) {
    if (ratio(color, against) >= target) return { rgb: color, hex: hex(color), ratio: ratio(color, against), deltaE: 0 };
    const [L, a, b] = toOklab(color);
    const C = Math.hypot(a, b), h = Math.atan2(b, a);
    const options = [];
    for (const dir of [-1, 1]) {
      for (let l = L; l >= 0 && l <= 1; l += dir * 0.002) {
        const rgb = oklchToRgb(l, C, h).map(Math.round);
        const r = ratio(rgb, against);
        if (r >= target) { options.push({ rgb, hex: hex(rgb), ratio: r, deltaE: deltaE(rgb, color) }); break; }
      }
    }
    if (!options.length) return null;
    return options.sort((x, y) => x.deltaE - y.deltaE)[0];
  }

  // Testo grande secondo WCAG: ≥ 24px, oppure ≥ 18.66px in grassetto
  function isLargeText(fontSize, fontWeight) {
    const px = Number((/\((\d+(?:\.\d+)?)px\)/.exec(fontSize || '') || /(\d+(?:\.\d+)?)px/.exec(fontSize || '') || [])[1]) || 0;
    const bold = /bold|[6-9]00/.test(String(fontWeight || ''));
    return px >= 24 || (bold && px >= 18.66);
  }

  window.Color = { parse, hex, ratio, luminance, nearest, deltaE, isLargeText };
})();
