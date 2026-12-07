'use strict';

/* Funzioni condivise da tutte le viste: i18n, API, router, download, finestre di dialogo. */
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignora */ } },
  };

  const App = {
    $, $$, esc, store,
    lang: store.get('wcag-lang', 'it') === 'en' ? 'en' : 'it',
    langListeners: [],
    reportHooks: [], // funzioni chiamate a ogni rendering del report (es. verifica guidata)
    views: {},
    data: window.WCAG_DATA,
  };

  App.t = (key, ...args) => {
    const v = window.I18N[App.lang][key] ?? window.I18N.it[key] ?? key;
    return typeof v === 'function' ? v(...args) : v;
  };
  App.onLang = (fn) => App.langListeners.push(fn);
  App.setLang = (l) => {
    App.lang = l;
    store.set('wcag-lang', l);
    App.applyStaticI18n();
    App.langListeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
  };
  App.applyStaticI18n = (root = document) => {
    if (root === document) { document.documentElement.lang = App.lang; document.title = App.t('pageTitle'); }
    $$('[data-i18n]', root).forEach((el) => { el.textContent = App.t(el.dataset.i18n); });
    $$('[data-i18n-html]', root).forEach((el) => { el.innerHTML = App.t(el.dataset.i18nHtml); });
    $$('[data-i18n-ph]', root).forEach((el) => { el.placeholder = App.t(el.dataset.i18nPh); });
    $$('[data-i18n-aria]', root).forEach((el) => { el.setAttribute('aria-label', App.t(el.dataset.i18nAria)); });
    $$('.lang-btn', root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === App.lang)));
  };

  App.fmtDate = (iso, withTime = true) => {
    if (!iso) return '—';
    const d = new Date(iso);
    return withTime ? d.toLocaleString(App.lang === 'it' ? 'it-IT' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' })
      : d.toLocaleDateString(App.lang === 'it' ? 'it-IT' : 'en-GB');
  };

  // Errori API tradotti
  App.errorText = (code, detail) => {
    const key = 'err_' + code;
    return window.I18N.it[key] ? App.t(key, detail) : (detail || App.t('err_generic'));
  };
  App.api = async (method, path, body, opts = {}) => {
    const init = { method, headers: {} };
    if (body instanceof Blob) { init.body = body; init.headers['Content-Type'] = body.type; }
    else if (body !== undefined) { init.body = JSON.stringify(body); init.headers['Content-Type'] = 'application/json'; }
    const res = await fetch(path, init);
    const data = await res.json().catch(() => ({}));
    // Sessione scaduta o chiusa: torna alla schermata di accesso.
    if (res.status === 401 && !path.startsWith('/api/auth/') && App.onSignedOut) App.onSignedOut();
    if (!res.ok) {
      const e = new Error(App.errorText(data.error || 'generic', data.detail));
      e.code = data.error; e.detail = data.detail; e.data = data;
      throw e;
    }
    return data;
  };
  App.waitJob = async (jobId, onProgress) => {
    for (;;) {
      const j = await App.api('GET', '/api/jobs/' + jobId);
      if (onProgress) onProgress(j);
      if (j.status === 'done') return j.result;
      if (j.status === 'error') { const e = new Error(App.errorText(j.error, j.detail)); e.code = j.error; throw e; }
      await new Promise((r) => setTimeout(r, 800));
    }
  };

  // Messaggi brevi (annunciati agli screen reader)
  App.toast = (msg, kind = 'info') => {
    const box = $('#toast');
    box.textContent = msg;
    box.className = 'toast show ' + kind;
    clearTimeout(App._toastT);
    App._toastT = setTimeout(() => { box.className = 'toast'; }, 4000);
  };

  // Download e CSV
  App.download = (name, content, type, bom = type.startsWith('text/csv')) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bom ? '﻿' + content : content], { type }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  };
  App.csvCell = (v, sep = ';') => { const s = String(v ?? ''); return /["\n\r]/.test(s) || s.includes(sep) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  App.toCsv = (rows, sep = ';') => rows.map((r) => r.map((c) => App.csvCell(c, sep)).join(sep)).join('\r\n');

  // Finestra di dialogo generica con form. fields: [{name,label,type,value,options,required}]
  App.formDialog = ({ title, fields, submitLabel }) => new Promise((resolve) => {
    const dlg = $('#form-dialog');
    $('#fd-title').textContent = title;
    $('#fd-submit').textContent = submitLabel || App.t('save');
    $('#fd-fields').innerHTML = fields.map((f, i) => {
      const id = 'fd-' + i;
      const common = `id="${id}" name="${esc(f.name)}" ${f.required ? 'required' : ''}`;
      let input;
      if (f.type === 'textarea') input = `<textarea ${common} rows="${f.rows || 3}">${esc(f.value || '')}</textarea>`;
      else if (f.type === 'select') input = `<select ${common}>${f.options.map((o) => `<option value="${esc(o.value)}" ${o.value === f.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
      else input = `<input ${common} type="${f.type || 'text'}" value="${esc(f.value || '')}" ${f.list ? `list="${id}-l"` : ''} autocomplete="off">${f.list ? `<datalist id="${id}-l">${f.list.map((o) => `<option value="${esc(o)}">`).join('')}</datalist>` : ''}`;
      return `<div class="field"><label for="${id}">${esc(f.label)}${f.required ? ' *' : ''}</label>${input}${f.hint ? `<p class="hint">${esc(f.hint)}</p>` : ''}</div>`;
    }).join('');
    const opener = document.activeElement;
    const form = $('#fd-form');
    const onSubmit = (e) => {
      if (e.submitter && e.submitter.value === 'cancel') return;
      e.preventDefault();
      if (!form.reportValidity()) return;
      const out = {};
      fields.forEach((f) => { out[f.name] = form.elements[f.name].value; });
      done(out);
    };
    const done = (v) => {
      form.removeEventListener('submit', onSubmit);
      dlg.removeEventListener('close', onClose);
      if (dlg.open) dlg.close();
      if (opener && document.contains(opener)) opener.focus();
      resolve(v);
    };
    const onClose = () => done(null);
    form.addEventListener('submit', onSubmit);
    dlg.addEventListener('close', onClose);
    App.applyStaticI18n(dlg);
    dlg.showModal();
  });
  App.confirm = (msg) => Promise.resolve(window.confirm(msg));

  // Progetti/release noti (per i suggerimenti nei campi)
  App.projects = [];
  App.loadProjects = async () => { try { App.projects = await App.api('GET', '/api/projects'); } catch { /* ok */ } return App.projects; };
  App.lastScope = () => store.get('wcag-scope', { project: '', release: '' });
  App.saveScope = (s) => store.set('wcag-scope', { project: s.project || '', release: s.release || '' });

  // --- Router a schede (hash) ----------------------------------------------------------
  App.route = (name, view) => { App.views[name] = view; };
  App.go = (name, param) => { location.hash = '#/' + name + (param ? '/' + encodeURIComponent(param) : ''); };
  App.current = null;
  function onHash() {
    const m = /^#\/([\w-]+)(?:\/(.*))?$/.exec(location.hash) || [];
    const name = App.views[m[1]] ? m[1] : 'scan';
    const param = m[2] ? decodeURIComponent(m[2]) : null;
    $$('.view').forEach((v) => { v.hidden = v.id !== 'view-' + name; });
    $$('.main-nav a').forEach((a) => {
      if (a.dataset.view === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    const changed = App.current !== name;
    App.current = name;
    const v = App.views[name];
    if (v && v.show) v.show(param);
    if (changed) {
      const h = $('#view-' + name + ' h1');
      if (h && document.readyState === 'complete' && App._navigated) { h.setAttribute('tabindex', '-1'); h.focus(); }
      App._navigated = true;
    }
    $('#nav-toggle')?.setAttribute('aria-expanded', 'false');
    $('.main-nav')?.classList.remove('open');
  }
  App.start = () => {
    App.applyStaticI18n();
    $$('.lang-btn').forEach((b) => b.addEventListener('click', () => App.setLang(b.dataset.lang)));
    const tog = $('#nav-toggle');
    tog.addEventListener('click', () => {
      const open = tog.getAttribute('aria-expanded') !== 'true';
      tog.setAttribute('aria-expanded', String(open));
      $('.main-nav').classList.toggle('open', open);
    });
    window.addEventListener('hashchange', () => { if (App.user) onHash(); });
    // Prima l'accesso (auth.js), poi le viste.
    App.boot(() => { App.loadProjects(); onHash(); });
  };
  App.refreshView = () => onHash();

  // Piccoli componenti
  App.badge = (cls, text) => `<span class="badge ${esc(cls)}">${esc(text)}</span>`;
  App.impactBadge = (imp) => App.badge(imp, App.t('imp_' + imp));
  App.statusBadge = (st) => App.badge('st-' + st, App.t('tcs_' + st));
  App.scopeFields = (scope = App.lastScope()) => {
    const projects = App.projects.map((p) => p.name);
    const releases = [...new Set(App.projects.flatMap((p) => p.releases))];
    return [
      { name: 'project', label: App.t('project'), value: scope.project, list: projects },
      { name: 'release', label: App.t('release'), value: scope.release, list: releases },
    ];
  };

  window.App = App;
})();
