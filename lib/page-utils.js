'use strict';

/*
 * Codice eseguito DENTRO la pagina analizzata (iniettato come init script).
 * - __a11y.cssPath / xpath / describe: selettori e dettagli di un elemento
 * - __a11y.arm / checkDynamic: traccia i contenuti che compaiono dopo un'azione dell'utente
 *   e controlla focus nelle modali e messaggi non annunciati.
 */
function pageUtils() {
  if (window.__a11y) return;
  const changed = new Set();
  let armed = false;

  const cssEscape = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/[^\w-]/g, '\\$&'));

  function cssPath(el) {
    if (!(el instanceof Element)) return '';
    if (el.id && document.querySelectorAll('#' + cssEscape(el.id)).length === 1) return '#' + cssEscape(el.id);
    for (const a of ['data-testid', 'data-test', 'data-cy', 'name', 'aria-label']) {
      const v = el.getAttribute(a);
      if (v) {
        const sel = `${el.localName}[${a}="${v.replace(/"/g, '\\"')}"]`;
        try { if (document.querySelectorAll(sel).length === 1) return sel; } catch { /* selettore non valido */ }
      }
    }
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
      if (cur.id && document.querySelectorAll('#' + cssEscape(cur.id)).length === 1) { parts.unshift('#' + cssEscape(cur.id)); break; }
      let part = cur.localName;
      const parent = cur.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.localName === cur.localName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      cur = parent;
    }
    return parts.join(' > ') || el.localName;
  }

  function xpath(el) {
    if (!(el instanceof Element)) return '';
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
      let i = 1;
      for (let s = cur.previousElementSibling; s; s = s.previousElementSibling) if (s.localName === cur.localName) i++;
      parts.unshift(`${cur.localName}[${i}]`);
      cur = cur.parentElement;
    }
    return '/' + parts.join('/');
  }

  function attrs(el) {
    const out = {};
    for (const a of el.attributes) {
      if (/^(aria-|role$|id$|alt$|title$|for$|lang$|tabindex$|type$|name$|href$|placeholder$|autocomplete$|hidden$|class$)/.test(a.name)) {
        out[a.name] = a.value.length > 200 ? a.value.slice(0, 200) + '…' : a.value;
      }
    }
    return out;
  }

  // Nome e ruolo accessibili calcolati con axe-core (stesso algoritmo delle regole).
  function accName(el) {
    try {
      if (!window.axe) return null;
      try { axe.teardown(); } catch { /* ok */ }
      axe.setup(document);
      const vn = axe.utils.getNodeFromTree(el);
      const res = { name: vn ? axe.commons.text.accessibleTextVirtual(vn) : '', role: axe.commons.aria.getRole(el) || null };
      axe.teardown();
      return res;
    } catch { return null; }
  }

  function describe(sel) {
    let el = null;
    try { el = typeof sel === 'string' ? document.querySelector(sel) : sel; } catch { /* ok */ }
    if (!el) return null;
    const an = accName(el);
    return { xpath: xpath(el), css: cssPath(el), attrs: attrs(el), accName: an ? an.name : null, role: an ? an.role : null };
  }

  function visible(el) {
    if (!el || !el.isConnected) return false;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  const LIVE_ROLES = ['alert', 'status', 'log', 'marquee', 'timer', 'alertdialog'];
  function inLiveRegion(el) {
    for (let c = el; c && c.nodeType === 1; c = c.parentElement) {
      const live = c.getAttribute('aria-live');
      if (live && live !== 'off') return true;
      if (LIVE_ROLES.includes(c.getAttribute('role'))) return true;
      if (c.localName === 'output') return true;
    }
    return false;
  }
  const MSG_HINT = /(error|errore|alert|avviso|invalid|warning|messag|toast|notif|feedback|success|esito|status)/i;
  const ERR_TEXT = /(errat|error|invalid|non valid|obbligatori|required|failed|fallit|incorrect|scadut|wrong|non corrett|impossibile)/i;

  const mo = new MutationObserver((records) => {
    if (!armed) return;
    for (const r of records) {
      if (r.type === 'childList') r.addedNodes.forEach((n) => changed.add(n.nodeType === 1 ? n : n.parentElement));
      else if (r.type === 'characterData') changed.add(r.target.parentElement);
      else if (r.type === 'attributes') changed.add(r.target);
    }
  });
  const start = () => mo.observe(document.documentElement, {
    childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style', 'class', 'hidden', 'open', 'aria-hidden'],
  });
  if (document.documentElement) start(); else document.addEventListener('DOMContentLoaded', start);

  function openDialogs() {
    return [...document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')]
      .filter((d) => visible(d) && d.getAttribute('aria-hidden') !== 'true');
  }

  function checkDynamic() {
    const issues = [];
    // 1. Modale aperta ma focus fuori (WCAG 2.4.3)
    const ae = document.activeElement;
    for (const d of openDialogs()) {
      if (!ae || !d.contains(ae)) {
        issues.push({ rule: 'dyn-focus-not-in-dialog', kind: 'violation', selector: cssPath(d), html: d.outerHTML.slice(0, 600),
          detail: { focusedElement: ae && ae !== document.body ? cssPath(ae) : 'body' } });
      }
    }
    // 2. Contenuti comparsi dopo l'interazione, non in una regione live (WCAG 4.1.3 / 3.3.1)
    const roots = [...changed].filter((el) => el && el.nodeType === 1 && visible(el) && (el.innerText || '').trim().length > 1);
    const top = roots.filter((el) => !roots.some((o) => o !== el && o.contains(el)));
    const INTERACTIVE = 'input, button, select, textarea, a[href], [role="button"], [tabindex]';
    const seen = new Set();
    for (const root of top) {
      if (openDialogs().some((d) => d.contains(root) || root.contains(d))) continue; // le modali sono gestite sopra
      if (root.matches('body, main, html') || root.querySelector('main, nav, header, footer')) continue; // cambio pagina SPA
      // Candidati: il contenitore stesso o i suoi discendenti "messaggio" (testo breve, senza controlli interattivi)
      const cands = [root, ...root.querySelectorAll('*')].filter((el) => {
        if (!visible(el) || el.matches(INTERACTIVE) || el.querySelector(INTERACTIVE)) return false;
        const text = (el.innerText || '').trim();
        if (text.length < 2 || text.length > 300) return false;
        const hint = MSG_HINT.test(el.id + ' ' + (typeof el.className === 'string' ? el.className : '') + ' ' + (el.getAttribute('role') || ''));
        return hint || ERR_TEXT.test(text);
      });
      // Tiene i candidati più esterni (evita di segnalare sia il contenitore sia i figli)
      const outer = cands.filter((el) => !cands.some((o) => o !== el && o.contains(el)));
      for (const el of outer) {
        if (seen.has(el) || inLiveRegion(el)) continue;
        seen.add(el);
        const text = (el.innerText || '').trim().replace(/\s+/g, ' ');
        const isError = ERR_TEXT.test(text);
        issues.push({ rule: 'dyn-message-not-announced', kind: isError ? 'violation' : 'incomplete', selector: cssPath(el),
          html: el.outerHTML.slice(0, 600), detail: { text: text.slice(0, 160), isError } });
      }
    }
    changed.clear();
    // 3. Ridisposizione: scorrimento orizzontale a larghezze ridotte (WCAG 1.4.10)
    const vw = document.documentElement.clientWidth || window.innerWidth;
    // Il criterio 1.4.10 si valuta a 320px CSS: lì lo scorrimento è una violazione.
    // A larghezze maggiori (es. smartphone a 390px) è solo un caso da verificare.
    if (vw <= 420) {
      const sw = document.documentElement.scrollWidth;
      if (sw > vw + 2) {
        issues.push({ rule: 'dyn-reflow', kind: vw <= 322 ? 'violation' : 'incomplete', selector: 'html', html: `<html> scrollWidth=${sw}px, viewport=${vw}px`,
          detail: { scrollWidth: sw, viewport: vw } });
      }
    }
    return issues;
  }

  window.__a11y = {
    cssPath, xpath, describe, checkDynamic, visible,
    arm() { changed.clear(); armed = true; },
    get armed() { return armed; },
    elementAt(x, y) {
      const el = document.elementFromPoint(x, y);
      if (!el) return null;
      // risale al primo elemento interattivo
      const target = el.closest('a, button, input, select, textarea, summary, label, [role], [tabindex], [onclick]') || el;
      const an = accName(target);
      return { css: cssPath(target), tag: target.localName, type: target.getAttribute('type'), text: (target.innerText || target.value || '').trim().slice(0, 60),
        name: an ? an.name : '', role: an ? an.role : '', editable: target.matches('input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]), textarea, [contenteditable=""], [contenteditable=true]') };
    },
  };
}

module.exports = { pageUtils, PAGE_UTILS_SOURCE: `(${pageUtils.toString()})();` };
