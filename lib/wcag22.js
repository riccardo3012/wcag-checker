'use strict';

/*
 * Controlli automatici per i criteri introdotti da WCAG 2.2 (oltre a target-size di axe-core, 2.5.8):
 * - 2.4.11 Focus non oscurato: porta il focus su ogni elemento interattivo e verifica che non sia
 *   completamente coperto da elementi fissi o appiccicosi (intestazioni, banner, chat).
 * - 3.3.8 Autenticazione accessibile: campi di accesso che bloccano l'incolla, password con
 *   autocomplete="off", CAPTCHA nel modulo di accesso.
 * - 2.5.7 Movimenti di trascinamento: elementi trascinabili da verificare (serve un'alternativa).
 * Eseguiti solo nella scansione singola, dopo gli altri controlli: spostano il focus nella pagina.
 */

const RULES = {
  'wcag22-focus-obscured': {
    impact: 'serious', criteria: ['2.4.11'], helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html',
    it: { title: 'L\'elemento con il focus è completamente nascosto da un elemento fisso', description: 'Quando un elemento riceve il focus da tastiera non deve essere del tutto coperto da contenuti dell\'autore come intestazioni o piè di pagina fissi, banner o finestre di chat.' },
    en: { title: 'Focused element is entirely hidden by a fixed element', description: 'When an element receives keyboard focus it must not be entirely covered by author content such as sticky headers or footers, banners or chat widgets.' },
  },
  'wcag22-paste-blocked': {
    impact: 'serious', criteria: ['3.3.8'], helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/accessible-authentication-minimum.html',
    it: { title: 'Il campo di accesso impedisce di incollare', description: 'Bloccare l\'incolla nei campi di nome utente, password o codice obbliga a ricordare o trascrivere: è un test cognitivo. Gli utenti devono poter incollare e usare il gestore di password.' },
    en: { title: 'Sign-in field blocks pasting', description: 'Blocking paste in username, password or code fields forces users to remember or transcribe: a cognitive function test. Users must be able to paste and use password managers.' },
  },
  'wcag22-autocomplete-off': {
    impact: 'moderate', criteria: ['3.3.8'], helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/accessible-authentication-minimum.html',
    it: { title: 'Campo password con autocomplete="off"', description: 'autocomplete="off" su un campo di accesso può impedire al gestore di password di compilarlo. Usa autocomplete="current-password" (e "username" sul nome utente) e verifica che il gestore di password funzioni.' },
    en: { title: 'Password field with autocomplete="off"', description: 'autocomplete="off" on a sign-in field can stop password managers from filling it. Use autocomplete="current-password" (and "username" on the user field) and check the password manager works.' },
  },
  'wcag22-auth-captcha': {
    impact: 'serious', criteria: ['3.3.8'], helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/accessible-authentication-minimum.html',
    it: { title: 'CAPTCHA nel modulo di accesso', description: 'Un CAPTCHA che chiede di riconoscere o trascrivere testo è un test cognitivo: verifica che esista un\'alternativa (es. riconoscimento di oggetti, link via email, passkey) o un meccanismo di aiuto.' },
    en: { title: 'CAPTCHA in the sign-in form', description: 'A CAPTCHA asking to recognise or transcribe text is a cognitive function test: check an alternative exists (e.g. object recognition, email link, passkey) or a help mechanism.' },
  },
  'wcag22-dragging': {
    impact: 'moderate', criteria: ['2.5.7'], helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements.html',
    it: { title: 'Elemento trascinabile: serve un\'alternativa senza trascinamento', description: 'Le funzioni che si usano trascinando devono essere utilizzabili anche con un solo puntatore senza trascinare (clic, tocco, pulsanti), salvo che il trascinamento sia essenziale.' },
    en: { title: 'Draggable element: a non-dragging alternative is needed', description: 'Functions operated by dragging must also be operable with a single pointer without dragging (click, tap, buttons), unless dragging is essential.' },
  },
  // Livello AAA
  'aaa-target-size': {
    impact: 'minor', criteria: ['2.5.5'], helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced.html',
    it: { title: 'Bersaglio più piccolo di 44×44 px (AAA)', description: 'A livello AAA i bersagli dei puntatori devono misurare almeno 44×44 px CSS. Eccezioni: link dentro il testo, controlli nativi non modificati, controlli equivalenti della dimensione giusta nella stessa pagina.' },
    en: { title: 'Target smaller than 44×44 px (AAA)', description: 'At level AAA pointer targets must be at least 44×44 CSS px. Exceptions: links inside text, unmodified native controls, equivalent controls of the right size on the same page.' },
  },
  'aaa-focus-obscured': {
    impact: 'minor', criteria: ['2.4.12'], helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-enhanced.html',
    it: { title: 'L\'elemento con il focus è in parte nascosto da un elemento fisso (AAA)', description: 'A livello AAA nessuna parte dell\'elemento con il focus deve essere coperta da contenuti dell\'autore come intestazioni fisse o banner.' },
    en: { title: 'Focused element is partly hidden by a fixed element (AAA)', description: 'At level AAA no part of the focused element may be covered by author content such as sticky headers or banners.' },
  },
};

// --- Codice eseguito nella pagina -------------------------------------------------------
function inPageChecks({ budgetMs, aa = true, aaa = false, v22 = true }) {
  const u = window.__a11y;
  const started = Date.now();
  const out = [];
  const html = (el) => { const h = el.outerHTML; return h.length > 600 ? h.slice(0, 600) + '…' : h; };
  const add = (rule, kind, el, detail = {}) => out.push({ rule, kind, selector: u.cssPath(el), html: html(el), detail });

  // 2.5.5 (AAA) – bersagli di almeno 44×44 px.
  // Violazione certa solo quando nessuna eccezione può applicarsi; altrimenti "da verificare":
  // - controllo nativo con la dimensione predefinita del browser (eccezione "user agent control");
  // - un link equivalente (stesso indirizzo) di almeno 44×44 px nella pagina (eccezione "equivalent").
  if (aaa) {
    const TARGETS = 'a[href], button, [role="button"], [role="link"], input[type="button"], input[type="submit"], input[type="reset"], input[type="image"], select, summary, [role="tab"], [role="menuitem"]';
    const NATIVE = 'button, select, summary, input[type="button"], input[type="submit"], input[type="reset"]';
    const inText = (el) => el.localName === 'a' && el.parentElement && [...el.parentElement.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1);
    const big = (r) => r.width >= 44 && r.height >= 44;
    // Documento "pulito" (senza CSS dell'autore) per misurare la dimensione predefinita del browser
    let frame = null;
    const pristine = () => {
      if (frame) return frame.contentDocument;
      frame = document.createElement('iframe');
      frame.setAttribute('aria-hidden', 'true');
      frame.style.cssText = 'position:absolute;left:-10000px;top:0;width:800px;height:200px;border:0;visibility:hidden';
      document.documentElement.appendChild(frame);
      const d = frame.contentDocument;
      d.open(); d.write('<!DOCTYPE html><html><head></head><body></body></html>'); d.close();
      return d;
    };
    const uaSized = (el, r) => {
      if (el.matches('[role]') && !['button', 'listbox', 'combobox'].includes(el.getAttribute('role'))) return false;
      try {
        const d = pristine();
        const c = el.cloneNode(true);
        for (const x of [c, ...c.querySelectorAll('*')]) for (const a of ['class', 'style', 'id', 'width', 'height', 'size']) x.removeAttribute(a);
        d.body.appendChild(c);
        const p = c.getBoundingClientRect();
        c.remove();
        return Math.abs(p.width - r.width) <= 1 && Math.abs(p.height - r.height) <= 1;
      } catch { return false; }
    };
    const bigHrefs = new Set();
    for (const a of document.querySelectorAll('a[href]')) if (u.visible(a) && big(a.getBoundingClientRect())) bigHrefs.add(a.href);
    let n = 0;
    try {
      for (const el of document.querySelectorAll(TARGETS)) {
        if (n >= 40 || !u.visible(el) || inText(el)) continue;
        const r = el.getBoundingClientRect();
        if (big(r)) continue;
        const detail = { width: Math.round(r.width), height: Math.round(r.height) };
        if (el.matches(NATIVE) && uaSized(el, r)) add('aaa-target-size', 'incomplete', el, { ...detail, exception: 'native' });
        else if (el.localName === 'a' && bigHrefs.has(el.href)) add('aaa-target-size', 'incomplete', el, { ...detail, exception: 'equivalent' });
        else add('aaa-target-size', 'violation', el, detail);
        n++;
      }
    } finally { if (frame) frame.remove(); }
  }

  if (!aa && !aaa) return out;
  // 3.3.8 – campi di accesso
  const creds = [...document.querySelectorAll('input[type="password"], input[autocomplete~="username"], input[autocomplete~="current-password"], input[autocomplete~="one-time-code"]')]
    .filter((el) => u.visible(el)).slice(0, 20);
  for (const el of creds) {
    let ev;
    try { ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() }); } catch { ev = new Event('paste', { bubbles: true, cancelable: true }); }
    const blockedAttr = /return\s+false|preventDefault/.test(el.getAttribute('onpaste') || '');
    try { el.dispatchEvent(ev); } catch { /* ok */ }
    if (ev.defaultPrevented || blockedAttr) add('wcag22-paste-blocked', 'violation', el, { field: el.type || el.getAttribute('autocomplete') || '' });
    else if (el.type === 'password' && /^off$/i.test((el.getAttribute('autocomplete') || '').trim())) add('wcag22-autocomplete-off', 'incomplete', el, { field: 'password' });
  }
  const pwForms = new Set(creds.filter((el) => el.type === 'password').map((el) => el.form || el.closest('form, [role="form"], main, body')));
  for (const f of pwForms) {
    const cap = f && f.querySelector('.g-recaptcha, .h-captcha, .cf-turnstile, iframe[src*="captcha" i], img[src*="captcha" i], img[alt*="captcha" i], input[name*="captcha" i]');
    if (cap) add('wcag22-auth-captcha', 'incomplete', cap, {});
  }

  // 2.5.7 – elementi trascinabili
  const drag = [...document.querySelectorAll('[draggable="true"], [data-rbd-draggable-id], [data-rfd-draggable-id], .ui-sortable, .ui-draggable, [cdkdrag], [data-sortable], .sortable-item, .draggable')]
    .filter((el) => u.visible(el));
  const dragTop = drag.filter((el) => !drag.some((o) => o !== el && o.contains(el))).slice(0, 10);
  for (const el of dragTop) add('wcag22-dragging', 'incomplete', el, {});

  // 2.4.11 – focus coperto da elementi fissi/appiccicosi
  const fixed = new Set();
  const all = document.body ? document.body.getElementsByTagName('*') : [];
  for (let i = 0; i < all.length && i < 15000; i++) {
    const el = all[i];
    const p = getComputedStyle(el).position;
    if ((p === 'fixed' || p === 'sticky') && u.visible(el)) fixed.add(el);
  }
  if (fixed.size) {
    const sx = window.scrollX;
    const sy = window.scrollY;
    const prevFocus = document.activeElement;
    const FOCUSABLE = 'a[href], button:not([disabled]), input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';
    const items = [...document.querySelectorAll(FOCUSABLE)].filter((el) => u.visible(el)).slice(0, 400);
    const fixedAncestor = (el) => { for (let c = el; c && c !== document.body; c = c.parentElement) if (fixed.has(c)) return c; return null; };
    const COOKIE = /(cookie|consent|gdpr|privacy|onetrust|cmp|iubenda|didomi|cookiebot)/i;
    const reported = new Set();
    for (const el of items) {
      if (Date.now() - started > budgetMs) break;
      if (fixedAncestor(el)) continue; // l'elemento fa parte del contenuto fisso stesso
      try { el.focus({ preventScroll: false }); } catch { continue; }
      if (document.activeElement !== el) continue;
      const r = el.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      const vh = document.documentElement.clientHeight;
      if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) continue;
      const x1 = Math.max(r.left + 2, 1), x2 = Math.min(r.right - 2, vw - 1), y1 = Math.max(r.top + 2, 1), y2 = Math.min(r.bottom - 2, vh - 1);
      const pts = [[(x1 + x2) / 2, (y1 + y2) / 2], [x1, y1], [x2, y1], [x1, y2], [x2, y2]];
      let cover = null;
      let covered = 0;
      for (const [x, y] of pts) {
        const top = document.elementFromPoint(x, y);
        if (!top || top === el || el.contains(top) || top.contains(el)) continue;
        const fa = fixedAncestor(top);
        if (!fa || fa.contains(el)) continue;
        covered++;
        cover = cover || fa;
      }
      // in parte fuori dallo schermo ma senza coperture: non conta
      const hidden = covered === pts.length;
      if (aaa && v22 && covered > 0 && (!hidden || !aa) && cover && !reported.has(el)) {
        reported.add(el);
        add('aaa-focus-obscured', 'violation', el, { coveredBy: u.cssPath(cover) });
      }
      if (!aa) continue;
      if (hidden && cover && !reported.has(el)) {
        reported.add(el);
        const label = (cover.id ? '#' + cover.id : '') + ' ' + (typeof cover.className === 'string' ? cover.className : '') + ' ' + (cover.getAttribute('aria-label') || '');
        // Banner dei cookie o pannelli richiudibili: da verificare (si possono chiudere senza spostare il focus?)
        add('wcag22-focus-obscured', COOKIE.test(label) || cover.matches('[role="dialog"], dialog') ? 'incomplete' : 'violation', el, { coveredBy: u.cssPath(cover) });
        if (reported.size >= 15) break;
      }
    }
    try { if (prevFocus && prevFocus.focus) prevFocus.focus({ preventScroll: true }); else document.activeElement.blur(); } catch { /* ok */ }
    try { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); } catch { /* ok */ }
    window.scrollTo(sx, sy);
  }
  return out;
}

async function runWcag22Checks(page, { budgetMs = 4000, aa = true, aaa = false, v22 = true } = {}) {
  return page.evaluate(inPageChecks, { budgetMs, aa: aa && v22, aaa, v22 }).catch(() => []);
}

module.exports = { RULES, runWcag22Checks };
