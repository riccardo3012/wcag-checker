'use strict';

/* Code Inspector: codice problematico, codice corretto (generato), motivazione tecnica e riferimenti. */
(() => {
  const { esc, t } = App;
  const { CRITERIA, FIXES } = App.data;

  const ARIA_ATTRS = ['aria-activedescendant', 'aria-atomic', 'aria-autocomplete', 'aria-braillelabel', 'aria-brailleroledescription', 'aria-busy', 'aria-checked', 'aria-colcount', 'aria-colindex', 'aria-colindextext', 'aria-colspan', 'aria-controls', 'aria-current', 'aria-describedby', 'aria-description', 'aria-details', 'aria-disabled', 'aria-dropeffect', 'aria-errormessage', 'aria-expanded', 'aria-flowto', 'aria-grabbed', 'aria-haspopup', 'aria-hidden', 'aria-invalid', 'aria-keyshortcuts', 'aria-label', 'aria-labelledby', 'aria-level', 'aria-live', 'aria-modal', 'aria-multiline', 'aria-multiselectable', 'aria-orientation', 'aria-owns', 'aria-placeholder', 'aria-posinset', 'aria-pressed', 'aria-readonly', 'aria-relevant', 'aria-required', 'aria-roledescription', 'aria-rowcount', 'aria-rowindex', 'aria-rowindextext', 'aria-rowspan', 'aria-selected', 'aria-setsize', 'aria-sort', 'aria-valuemax', 'aria-valuemin', 'aria-valuenow', 'aria-valuetext'];
  const ROLES = ['alert', 'alertdialog', 'application', 'article', 'banner', 'blockquote', 'button', 'caption', 'cell', 'checkbox', 'code', 'columnheader', 'combobox', 'complementary', 'contentinfo', 'definition', 'deletion', 'dialog', 'document', 'emphasis', 'feed', 'figure', 'form', 'generic', 'grid', 'gridcell', 'group', 'heading', 'img', 'insertion', 'link', 'list', 'listbox', 'listitem', 'log', 'main', 'marquee', 'math', 'menu', 'menubar', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'meter', 'navigation', 'none', 'note', 'option', 'paragraph', 'presentation', 'progressbar', 'radio', 'radiogroup', 'region', 'row', 'rowgroup', 'rowheader', 'scrollbar', 'search', 'searchbox', 'separator', 'slider', 'spinbutton', 'status', 'strong', 'subscript', 'superscript', 'switch', 'tab', 'table', 'tablist', 'tabpanel', 'term', 'textbox', 'time', 'timer', 'toolbar', 'tooltip', 'tree', 'treegrid', 'treeitem'];
  const AUTOCOMPLETE = ['name', 'honorific-prefix', 'given-name', 'additional-name', 'family-name', 'honorific-suffix', 'nickname', 'username', 'new-password', 'current-password', 'one-time-code', 'organization-title', 'organization', 'street-address', 'address-line1', 'address-line2', 'address-line3', 'address-level4', 'address-level3', 'address-level2', 'address-level1', 'country', 'country-name', 'postal-code', 'cc-name', 'cc-given-name', 'cc-additional-name', 'cc-family-name', 'cc-number', 'cc-exp', 'cc-exp-month', 'cc-exp-year', 'cc-csc', 'cc-type', 'transaction-currency', 'transaction-amount', 'language', 'bday', 'bday-day', 'bday-month', 'bday-year', 'sex', 'url', 'photo', 'tel', 'tel-country-code', 'tel-national', 'tel-area-code', 'tel-local', 'tel-extension', 'email', 'impp', 'on', 'off'];

  // Tecniche W3C più pertinenti per regola
  const TECHNIQUES = {
    'image-alt': ['H37', 'html'], 'input-image-alt': ['H36', 'html'], 'area-alt': ['H24', 'html'], 'role-img-alt': ['ARIA6', 'aria'], 'svg-img-alt': ['ARIA6', 'aria'],
    'button-name': ['ARIA14', 'aria'], 'link-name': ['ARIA8', 'aria'], 'label': ['H44', 'html'], 'select-name': ['H44', 'html'],
    'html-has-lang': ['H57', 'html'], 'html-lang-valid': ['H57', 'html'], 'valid-lang': ['H58', 'html'], 'document-title': ['H25', 'html'],
    'frame-title': ['H64', 'html'], 'color-contrast': ['G18', 'general'], 'list': ['H48', 'html'], 'listitem': ['H48', 'html'],
    'bypass': ['G1', 'general'], 'autocomplete-valid': ['H98', 'html'], 'dyn-message-not-announced': ['ARIA19', 'aria'],
    'dyn-focus-not-in-dialog': ['SCR26', 'client-side-script'], 'dyn-reflow': ['C32', 'css'], 'meta-viewport': ['C28', 'css'],
    'aria-hidden-focus': ['ARIA4', 'aria'], 'td-headers-attr': ['H43', 'html'], 'th-has-data-cells': ['H51', 'html'],
  };

  function lev(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    return d[a.length][b.length];
  }
  const closest = (word, list) => list.reduce((best, w) => { const s = lev(word, w); return s < best[1] ? [w, s] : best; }, [null, 99])[0];

  const ph = (key) => t(key);

  // Analizza lo snippet HTML in un elemento modificabile
  function parseSnippet(html) {
    const clean = html.replace(/…$/, '');
    if (/^<html[\s>]/i.test(clean)) return null; // il tag <html> va trattato come stringa
    const tpl = document.createElement('template');
    tpl.innerHTML = clean;
    return tpl.content.firstElementChild ? tpl : null;
  }
  const serialize = (tpl) => tpl.innerHTML;

  /** Genera il codice corretto per un elemento. Restituisce stringa o null. */
  function generateFix(rule, node) {
    const html = node.html || '';
    const id = rule.id;
    // Casi gestiti come testo
    if (id === 'html-has-lang' || id === 'html-lang-valid') {
      return html.replace(/<html\b([^>]*?)(\slang="[^"]*")?([^>]*)>/i, (m, a, _l, b) => `<html${a} lang="${App.lang === 'en' ? 'en' : 'it'}"${b}>`);
    }
    if (id === 'html-xml-lang-mismatch') return html.replace(/xml:lang="[^"]*"/i, `xml:lang="${App.lang === 'en' ? 'en' : 'it'}"`);
    if (id === 'document-title') return `<head>\n  <title>${esc(ph('phTitle'))}</title>\n</head>`;
    if (id === 'dyn-reflow') return `/* CSS */\n* { box-sizing: border-box; }\nimg, video, table, pre { max-width: 100%; }\n.contenitore { width: auto; max-width: 100%; overflow-wrap: anywhere; }\n@media (max-width: 320px) { .tabella-larga { display: block; overflow-x: auto; } }`;
    if (id === 'dyn-focus-not-in-dialog') {
      return `<!-- HTML -->\n<dialog id="dlg" aria-labelledby="dlg-title">\n  <h2 id="dlg-title">…</h2>\n  …\n</dialog>\n\n// JS: apri con showModal() e sposta il focus\nconst opener = document.activeElement;\ndlg.showModal();            // gestisce focus e trap automaticamente\n// alla chiusura riporta il focus\ndlg.addEventListener('close', () => opener.focus());`;
    }
    const tpl = parseSnippet(html);
    if (!tpl) return null;
    const el = tpl.content.firstElementChild;
    const setIfEmpty = (attr, val) => { if (!el.getAttribute(attr)) el.setAttribute(attr, val); };
    switch (id) {
      case 'image-alt': case 'input-image-alt': case 'area-alt':
        el.setAttribute('alt', ph('phAlt')); break;
      case 'role-img-alt': case 'object-alt': case 'aria-meter-name': case 'aria-progressbar-name': case 'aria-tooltip-name':
      case 'aria-command-name': case 'aria-toggle-field-name': case 'aria-input-field-name': case 'aria-tab-name': case 'scrollable-region-focusable':
        setIfEmpty('aria-label', ph('phLabel'));
        if (id === 'scrollable-region-focusable') el.setAttribute('tabindex', '0');
        break;
      case 'svg-img-alt': {
        const title = document.createElementNS('http://www.w3.org/2000/svg', 'title');
        title.textContent = ph('phAlt');
        el.insertBefore(title, el.firstChild);
        el.setAttribute('role', 'img');
        break;
      }
      case 'button-name': case 'link-name':
        if (!el.textContent.trim()) el.setAttribute('aria-label', ph(id === 'button-name' ? 'phAction' : 'phLink'));
        el.querySelectorAll('img:not([alt]), img[alt=""]').forEach((i) => i.setAttribute('alt', ph('phLink')));
        break;
      case 'input-button-name':
        el.setAttribute('value', ph('phAction')); break;
      case 'frame-title': case 'frame-title-unique':
        el.setAttribute('title', ph('phFrame')); break;
      case 'label': case 'select-name': {
        const fid = el.id || 'campo-1';
        el.id = fid;
        return `<label for="${esc(fid)}">${esc(ph('phFieldLabel'))}</label>\n${serialize(tpl)}`;
      }
      case 'aria-valid-attr':
        [...el.attributes].filter((a) => a.name.startsWith('aria-') && !ARIA_ATTRS.includes(a.name)).forEach((a) => {
          const fix = closest(a.name, ARIA_ATTRS);
          el.removeAttribute(a.name);
          if (fix) el.setAttribute(fix, a.value);
        });
        break;
      case 'aria-roles': case 'aria-deprecated-role': {
        const r = (el.getAttribute('role') || '').trim().split(/\s+/)[0];
        const fix = closest(r, ROLES);
        if (fix) el.setAttribute('role', fix);
        break;
      }
      case 'autocomplete-valid': {
        const v = (el.getAttribute('autocomplete') || '').split(/\s+/).pop();
        el.setAttribute('autocomplete', closest(v, AUTOCOMPLETE) || 'on');
        break;
      }
      case 'aria-hidden-body': case 'aria-hidden-focus':
        if (id === 'aria-hidden-body') el.removeAttribute('aria-hidden');
        else el.querySelectorAll('a[href], button, input, select, textarea, [tabindex]').forEach((f) => f.setAttribute('tabindex', '-1'));
        if (id === 'aria-hidden-focus') el.setAttribute('inert', '');
        break;
      case 'color-contrast': {
        const c = node.contrast;
        if (!c) return null;
        const fg = Color.parse(c.fg), bg = Color.parse(c.bg);
        const target = parseFloat(c.expected) || 4.5;
        const best = fg && bg ? Color.nearest(fg, bg, target) : null;
        if (!best) return null;
        const style = (el.getAttribute('style') || '').replace(/(^|;)\s*color\s*:[^;]*/i, '').trim();
        el.setAttribute('style', `${style ? style.replace(/;?$/, '; ') : ''}color: ${best.hex}`);
        break;
      }
      case 'meta-viewport': {
        const content = (el.getAttribute('content') || '').split(',').map((s) => s.trim())
          .filter((s) => !/^user-scalable\s*=\s*(no|0)$/i.test(s) && !/^maximum-scale\s*=\s*(0?\.\d+|1(\.0+)?)$/i.test(s));
        el.setAttribute('content', content.join(', ') || 'width=device-width, initial-scale=1');
        break;
      }
      case 'list':
        [...el.children].filter((c) => !['li', 'script', 'template'].includes(c.localName)).forEach((c) => {
          const li = document.createElement('li');
          c.replaceWith(li);
          li.appendChild(c);
        });
        break;
      case 'listitem':
        return `<ul>\n  ${html}\n</ul>`;
      case 'dlitem':
        return `<dl>\n  ${html}\n</dl>`;
      case 'duplicate-id-aria': case 'duplicate-id': case 'duplicate-id-active':
        el.id = (el.id || 'id') + '-2'; break;
      case 'p-as-heading': {
        const h = document.createElement('h2');
        h.innerHTML = el.innerHTML;
        el.replaceWith(h);
        break;
      }
      case 'marquee': case 'blink': {
        const s = document.createElement('span');
        s.innerHTML = el.innerHTML;
        el.replaceWith(s);
        break;
      }
      case 'meta-refresh':
        return `<!-- ${ph('phRemoved')} -->`;
      case 'dyn-message-not-announced':
        el.setAttribute('role', node.detail && node.detail.isError === false ? 'status' : 'alert');
        break;
      case 'nested-interactive':
        return null;
      case 'tabindex':
        el.setAttribute('tabindex', '0'); break;
      case 'valid-lang':
        el.setAttribute('lang', 'en'); break;
      case 'link-in-text-block':
        el.setAttribute('style', `${el.getAttribute('style') ? el.getAttribute('style').replace(/;?$/, '; ') : ''}text-decoration: underline`); break;
      case 'empty-heading':
        el.textContent = ph('phTitle'); break;
      case 'region': case 'landmark-one-main':
        return `<main>\n  ${html}\n</main>`;
      default:
        return null;
    }
    return serialize(tpl);
  }

  function references(rule) {
    const refs = [];
    for (const c of rule.criteria.filter((x) => CRITERIA[x])) {
      refs.push({ href: `https://www.w3.org/WAI/WCAG22/Understanding/${CRITERIA[c].slug}.html`, label: `W3C Understanding ${c} ${CRITERIA[c][App.lang].name}` });
      refs.push({ href: `https://www.w3.org/WAI/WCAG22/quickref/#${CRITERIA[c].slug}`, label: `W3C How to Meet ${c}` });
    }
    const tech = TECHNIQUES[rule.id];
    if (tech) refs.push({ href: `https://www.w3.org/WAI/WCAG22/Techniques/${tech[1]}/${tech[0]}`, label: `W3C ${t('technique')} ${tech[0]}` });
    if (rule.id.startsWith('aria') || ['button-name', 'link-name', 'dyn-focus-not-in-dialog'].includes(rule.id)) refs.push({ href: 'https://www.w3.org/WAI/ARIA/apg/', label: 'W3C ARIA Authoring Practices Guide' });
    if (rule.helpUrl) refs.push({ href: rule.helpUrl, label: rule.custom ? 'W3C' : `Deque axe: ${rule.id}` });
    return refs;
  }

  // --- Codice sorgente (lib/source-trace.js) ----------------------------------------------
  const srcBase = () => App.store.get('wcag-src-base', '');
  function sourceLabel(src) {
    if (!src) return '';
    if (!src.file) return src.component ? `${t('srcComponent')} ${src.component}` : '';
    const pos = src.line ? `:${src.line}${src.column ? ':' + src.column : ''}` : '';
    return src.via === 'html' ? `${t('srcHtml')} ${src.file}${pos ? ' · ' + t('srcLine', src.line) : ''}` : `${src.file}${pos}`;
  }
  // Link al file nel repository (GitHub, GitLab, Bitbucket…): base + percorso + #Lriga
  function sourceLink(src) {
    const base = srcBase();
    if (!src || !src.file || src.via === 'html' || src.url || !/^https?:\/\/[^\s]+$/i.test(base)) return null;
    return base.replace(/\/?$/, '/') + src.file.split('/').map(encodeURIComponent).join('/') + (src.line ? '#L' + src.line : '');
  }
  function renderSource(src) {
    if (!src && !App.reportTraced) return '';
    if (!src) return `<div class="ins-source"><h5>${esc(t('srcTitle'))}</h5><p class="hint">${esc(t('srcNone'))}</p></div>`;
    const link = sourceLink(src);
    const label = sourceLabel(src);
    const chain = src.components && src.components.length ? src.components.slice().reverse().join(' › ') : (src.component || '');
    const snip = src.snippet ? `<pre class="src-snippet"><code>${src.snippet.lines.map((l, i) => {
      const n = src.snippet.start + i;
      return `<span class="${n === src.snippet.line ? 'hl' : ''}"><span class="ln" aria-hidden="true">${n}</span>${esc(l)}</span>`;
    }).join('\n')}</code></pre>` : '';
    return `<div class="ins-source"><h5>${esc(t('srcTitle'))}</h5>
      <dl class="ins-grid">
        ${src.file ? `<dt>${esc(t('srcFile'))}</dt><dd>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer"><code>${esc(label)}</code></a>` : `<code>${esc(label)}</code>`}
          <button type="button" class="secondary small" data-copy="${esc(label)}">${esc(t('srcCopy'))}</button></dd>` : ''}
        ${src.url ? `<dt>URL</dt><dd><code class="break">${esc(src.url)}</code></dd>` : ''}
        ${chain ? `<dt>${esc(t('srcComponents'))}</dt><dd>${esc(chain)}</dd>` : ''}
        ${src.fn ? `<dt>${esc(t('srcFunction'))}</dt><dd><code>${esc(src.fn)}</code></dd>` : ''}
        <dt>${esc(t('srcVia'))}</dt><dd>${esc(t('srcVia_' + src.via))}${src.framework && src.via !== src.framework ? ' · ' + esc(src.framework) : ''}${src.detail === 'component-definition' ? ' · ' + esc(t('srcCompDef')) : ''} · ${esc(t('srcConf_' + src.confidence))}</dd>
      </dl>${snip}
      ${src.via === 'stack' && !src.snippet && src.url ? `<p class="hint">${esc(t('srcNoMap'))}</p>` : ''}
    </div>`;
  }

  const fixText = (r) => (FIXES[r.id] ? FIXES[r.id][App.lang === 'it' ? 0 : 1] : (window.I18N[App.lang]['fix_' + r.id] || t('seeDocs')));

  /** HTML del pannello Code Inspector per un elemento. */
  function render(rule, node) {
    const ins = node.inspect || {};
    const after = generateFix(rule, node);
    const tx = rule.text[App.lang] || rule.text.en;
    const attrs = Object.entries(ins.attrs || {});
    const aria = attrs.filter(([k]) => k.startsWith('aria-') || k === 'role');
    const other = attrs.filter(([k]) => !k.startsWith('aria-') && k !== 'role');
    let contrastBox = '';
    if (node.contrast) {
      const c = node.contrast;
      const target = parseFloat(c.expected) || 4.5;
      const fg = Color.parse(c.fg), bg = Color.parse(c.bg);
      const sFg = fg && bg ? Color.nearest(fg, bg, target) : null;
      const sBg = fg && bg ? Color.nearest(bg, fg, target) : null;
      contrastBox = `<div class="ins-contrast">
        <p><strong>${esc(t('ccRatio'))}:</strong> ${esc(c.ratio)}:1 · ${esc(t('ccRequired'))} ${esc(c.expected)} · ${esc(c.fontSize || '')} ${esc(c.fontWeight || '')}</p>
        <p class="swatches"><span class="sw" style="background:${esc(c.fg)}"></span> ${esc(t('ccText'))} ${esc(c.fg)}
          <span class="sw" style="background:${esc(c.bg)}"></span> ${esc(t('ccBg'))} ${esc(c.bg)}</p>
        ${sFg ? `<p>${esc(t('ccSuggestFg'))}: <span class="sw" style="background:${sFg.hex}"></span> <code>${sFg.hex}</code> (${sFg.ratio.toFixed(2)}:1)</p>` : ''}
        ${sBg ? `<p>${esc(t('ccSuggestBg'))}: <span class="sw" style="background:${sBg.hex}"></span> <code>${sBg.hex}</code> (${sBg.ratio.toFixed(2)}:1)</p>` : ''}
        <p><a href="#/contrast" data-cc-open="${esc(c.fg)}|${esc(c.bg)}">${esc(t('ccOpenTool'))}</a></p>
      </div>`;
    }
    return `<div class="inspector">
      <h4>${esc(t('codeInspector'))}</h4>
      <dl class="ins-grid">
        <dt>${esc(t('cssSelector'))}</dt><dd><code>${esc(ins.css || node.selector)}</code></dd>
        <dt>XPath</dt><dd><code>${esc(ins.xpath || '—')}</code></dd>
        <dt>${esc(t('accName'))}</dt><dd>${ins.accName ? `<q>${esc(ins.accName)}</q>` : `<em class="warn-text">${esc(t('accNameEmpty'))}</em>`}</dd>
        <dt>${esc(t('accRole'))}</dt><dd><code>${esc(ins.role || '—')}</code></dd>
        <dt>${esc(t('ariaAttrs'))}</dt><dd>${aria.length ? aria.map(([k, v]) => `<code>${esc(k)}="${esc(v)}"</code>`).join(' ') : '—'}</dd>
        ${other.length ? `<dt>${esc(t('otherAttrs'))}</dt><dd>${other.map(([k, v]) => `<code>${esc(k)}="${esc(v)}"</code>`).join(' ')}</dd>` : ''}
      </dl>
      ${contrastBox}
      ${renderSource(node.source)}
      <div class="before-after">
        <div><h5 class="ba-before">${esc(t('codeBefore'))}</h5><pre><code>${esc(node.html)}</code></pre></div>
        <div><h5 class="ba-after">${esc(t('codeAfter'))}</h5>${after ? `<pre><code>${esc(after)}</code></pre>
          <button type="button" class="secondary small" data-copy="${esc(after)}">${esc(t('copyCode'))}</button>` : `<p class="hint">${esc(t('noAutoFix'))}</p>`}</div>
      </div>
      <div class="rationale"><h5>${esc(t('rationale'))}</h5>
        <p>${esc(tx.description)}</p>
        <p>${esc(fixText(rule))}</p>
        ${after && /\[|…/.test(after) ? `<p class="hint">${esc(t('placeholderNote'))}</p>` : ''}
      </div>
      <div class="refs"><h5>${esc(t('officialRefs'))}</h5><ul>${references(rule).map((r) => `<li><a href="${esc(r.href)}" target="_blank" rel="noopener noreferrer">${esc(r.label)}</a></li>`).join('')}</ul></div>
    </div>`;
  }

  // Copia codice e apertura verificatore contrasto (delegati)
  document.addEventListener('click', async (e) => {
    const c = e.target.closest('[data-copy]');
    if (c) {
      try { await navigator.clipboard.writeText(c.dataset.copy); App.toast(t('copied')); } catch { App.toast(t('copyFailed'), 'error'); }
    }
    const o = e.target.closest('[data-cc-open]');
    if (o) { const [fg, bg] = o.dataset.ccOpen.split('|'); App.store.set('wcag-cc', { fg, bg }); }
  });

  window.Inspector = { render, generateFix, fixText, references, sourceLabel, sourceLink };
})();
