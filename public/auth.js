'use strict';

/* Accesso, account personale e gestione utenti (solo amministratori). */
(() => {
  const { $, esc, t } = App;
  const ROLES = ['admin', 'editor', 'viewer'];
  App.user = null;
  let mode = 'login'; // 'login' | 'setup'
  let afterLogin = null;

  App.can = (role) => !!App.user && ({ viewer: 1, editor: 2, admin: 3 })[App.user.role] >= ({ viewer: 1, editor: 2, admin: 3 })[role];

  function setUser(user) {
    App.user = user;
    const b = document.body;
    b.classList.toggle('signed-out', !user);
    b.classList.toggle('ro', !!user && user.role === 'viewer');
    b.classList.toggle('is-admin', !!user && user.role === 'admin');
    $('#user-box').hidden = !user;
    $('#auth-screen').hidden = !!user;
    if (user) $('#user-link').textContent = `${user.name} · ${t('role_' + user.role)}`;
    else document.querySelectorAll('.view').forEach((v) => { v.hidden = true; });
  }

  // --- Schermata di accesso / primo avvio ---------------------------------------------
  function renderAuth() {
    const setup = mode === 'setup';
    $('#auth-title').textContent = t(setup ? 'setupTitle' : 'loginTitle');
    $('#auth-intro').textContent = t(setup ? 'setupIntro' : 'loginIntro');
    $('#auth-submit').textContent = t(setup ? 'setupBtn' : 'loginBtn');
    const f = (id, label, type, ac, hint = '') => `<div class="field"><label for="${id}">${esc(label)}</label>
      <input id="${id}" name="${id}" type="${type}" autocomplete="${ac}" required ${hint ? `aria-describedby="${id}-h"` : ''} ${type === 'text' ? 'spellcheck="false" autocapitalize="none"' : ''}>
      ${hint ? `<p class="hint" id="${id}-h">${esc(hint)}</p>` : ''}</div>`;
    $('#auth-fields').innerHTML = setup
      ? f('au-code', t('setupCode'), 'text', 'off', t('setupCodeHint')) + f('au-user', t('username'), 'text', 'username', t('usernameHint'))
        + f('au-name', t('fullName'), 'text', 'name') + f('au-pass', t('password'), 'password', 'new-password', t('passwordHint'))
      : f('au-user', t('username'), 'text', 'username') + f('au-pass', t('password'), 'password', 'current-password');
    $('#au-name')?.removeAttribute('required');
  }
  function showAuth(m) {
    mode = m;
    setUser(null);
    renderAuth();
    $('#auth-error').hidden = true;
    const first = $('#auth-fields input');
    if (first) first.focus();
  }
  App.onSignedOut = () => { if (App.user) { App.toast(t('sessionExpired')); showAuth('login'); } };

  $('#auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#auth-error');
    err.hidden = true;
    const val = (id) => ($('#' + id) ? $('#' + id).value : '');
    const btn = $('#auth-submit');
    btn.disabled = true;
    try {
      const body = mode === 'setup'
        ? { code: val('au-code'), username: val('au-user'), name: val('au-name'), password: val('au-pass') }
        : { username: val('au-user'), password: val('au-pass') };
      const r = await App.api('POST', mode === 'setup' ? '/api/auth/setup' : '/api/auth/login', body);
      setUser(r.user);
      if (afterLogin) { const fn = afterLogin; afterLogin = null; fn(); } else App.refreshView();
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      if (mode === 'login') { $('#au-pass').value = ''; }
      $('#auth-fields input').focus();
    } finally { btn.disabled = false; }
  });

  $('#logout-btn').addEventListener('click', async () => {
    await App.api('POST', '/api/auth/logout').catch(() => {});
    afterLogin = null;
    showAuth('login');
  });

  // Avvio: se c'è una sessione valida mostra l'app, altrimenti l'accesso.
  App.boot = async (start) => {
    try {
      const r = await App.api('GET', '/api/auth/me');
      setUser(r.user);
      start();
    } catch (e) {
      afterLogin = start;
      showAuth(e.data && e.data.setup ? 'setup' : 'login');
    }
  };

  App.onLang(() => {
    if (!App.user) renderAuth();
    else setUser(App.user);
  });

  // --- Account personale -----------------------------------------------------------------
  App.route('account', {
    show() {
      const u = App.user;
      $('#account-body').innerHTML = `
        <dl class="kv"><dt>${esc(t('username'))}</dt><dd>${esc(u.username)}</dd><dt>${esc(t('role'))}</dt><dd>${esc(t('role_' + u.role))} – ${esc(t('roleDesc_' + u.role))}</dd></dl>
        <form id="acc-name" class="card-box">
          <h2>${esc(t('fullName'))}</h2>
          <div class="field"><label for="acc-n">${esc(t('fullName'))}</label><input id="acc-n" value="${esc(u.name)}" autocomplete="name" required></div>
          <button type="submit">${esc(t('save'))}</button>
        </form>
        <form id="acc-pass" class="card-box">
          <h2>${esc(t('changePassword'))}</h2>
          <div class="field"><label for="acc-cur">${esc(t('currentPassword'))}</label><input id="acc-cur" type="password" autocomplete="current-password" required></div>
          <div class="field"><label for="acc-new">${esc(t('newPassword'))}</label><input id="acc-new" type="password" autocomplete="new-password" required aria-describedby="acc-new-h"><p class="hint" id="acc-new-h">${esc(t('passwordHint'))}</p></div>
          <button type="submit">${esc(t('changePassword'))}</button>
        </form>`;
      $('#acc-name').addEventListener('submit', async (e) => {
        e.preventDefault();
        try { setUser({ ...App.user, ...(await App.api('PATCH', '/api/auth/me', { name: $('#acc-n').value })) }); App.toast(t('saved')); } catch (ex) { App.toast(ex.message, 'error'); }
      });
      $('#acc-pass').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await App.api('POST', '/api/auth/password', { current: $('#acc-cur').value, password: $('#acc-new').value });
          e.target.reset();
          App.toast(t('passwordChanged'));
        } catch (ex) { App.toast(ex.message, 'error'); }
      });
    },
  });

  // --- Gestione utenti (amministratori) ------------------------------------------------------
  let users = [];
  const roleOptions = () => ROLES.map((r) => ({ value: r, label: `${t('role_' + r)} – ${t('roleDesc_' + r)}` }));
  async function loadUsers() {
    try { users = await App.api('GET', '/api/users'); } catch (e) { $('#users-list').innerHTML = `<p class="error">${esc(e.message)}</p>`; return; }
    $('#users-list').innerHTML = `<div class="table-wrap"><table class="data">
      <caption class="sr">${esc(t('usersTitle'))}</caption>
      <thead><tr><th scope="col">${esc(t('username'))}</th><th scope="col">${esc(t('fullName'))}</th><th scope="col">${esc(t('role'))}</th><th scope="col">${esc(t('usrState'))}</th><th scope="col">${esc(t('usrLastLogin'))}</th><th scope="col">${esc(t('actions'))}</th></tr></thead>
      <tbody>${users.map((u) => `<tr>
        <th scope="row">${esc(u.username)}${u.id === App.user.id ? ` <span class="muted small">(${esc(t('usrYou'))})</span>` : ''}</th>
        <td>${esc(u.name)}</td><td>${esc(t('role_' + u.role))}</td>
        <td>${u.active ? esc(t('usrActive')) : `<span class="badge st-blocked">${esc(t('usrDisabled'))}</span>`}</td>
        <td>${esc(App.fmtDate(u.lastLogin))}</td>
        <td class="actions-cell">
          <button type="button" class="secondary small" data-act="edit" data-id="${esc(u.id)}" aria-label="${esc(t('edit') + ' ' + u.username)}">${esc(t('edit'))}</button>
          <button type="button" class="secondary small" data-act="reset" data-id="${esc(u.id)}" aria-label="${esc(t('usrReset') + ' ' + u.username)}">${esc(t('usrReset'))}</button>
          ${u.id === App.user.id ? '' : `<button type="button" class="danger small" data-act="del" data-id="${esc(u.id)}" aria-label="${esc(t('delete') + ' ' + u.username)}">${esc(t('delete'))}</button>`}
        </td></tr>`).join('')}</tbody></table></div>`;
  }
  $('#users-list').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const u = users.find((x) => x.id === b.dataset.id);
    if (!u) return;
    try {
      if (b.dataset.act === 'edit') {
        const v = await App.formDialog({ title: `${t('edit')}: ${u.username}`, fields: [
          { name: 'name', label: t('fullName'), value: u.name },
          { name: 'role', label: t('role'), type: 'select', value: u.role, options: roleOptions() },
          { name: 'active', label: t('usrState'), type: 'select', value: u.active ? '1' : '0', options: [{ value: '1', label: t('usrActive') }, { value: '0', label: t('usrDisabled') }] },
        ] });
        if (!v) return;
        await App.api('PATCH', '/api/users/' + u.id, { name: v.name, role: v.role, active: v.active === '1' });
      } else if (b.dataset.act === 'reset') {
        const v = await App.formDialog({ title: `${t('usrReset')}: ${u.username}`, fields: [
          { name: 'password', label: t('newPassword'), type: 'password', required: true, hint: t('usrResetHint') },
        ] });
        if (!v) return;
        await App.api('PATCH', '/api/users/' + u.id, { password: v.password });
      } else if (b.dataset.act === 'del') {
        if (!(await App.confirm(t('usrConfirmDelete', u.username)))) return;
        await App.api('DELETE', '/api/users/' + u.id);
      }
      App.toast(t('saved'));
      loadUsers();
    } catch (ex) { App.toast(ex.message, 'error'); }
  });
  $('#usr-new').addEventListener('click', async () => {
    const v = await App.formDialog({ title: t('usrNew'), submitLabel: t('usrCreate'), fields: [
      { name: 'username', label: t('username'), required: true, hint: t('usernameHint') },
      { name: 'name', label: t('fullName') },
      { name: 'role', label: t('role'), type: 'select', value: 'editor', options: roleOptions() },
      { name: 'password', label: t('usrTempPassword'), type: 'password', required: true, hint: t('usrTempPasswordHint') },
    ] });
    if (!v) return;
    try { await App.api('POST', '/api/users', v); App.toast(t('usrCreated', v.username)); loadUsers(); } catch (ex) { App.toast(ex.message, 'error'); }
  });
  App.route('users', { show() { if (App.can('admin')) loadUsers(); else App.go('scan'); } });
})();
