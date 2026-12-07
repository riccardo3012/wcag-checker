'use strict';
/*
 * Gestione utenti da riga di comando (utile se si perde la password dell'amministratore).
 *   npm run users -- list
 *   npm run users -- add <nome-utente> [admin|editor|viewer]
 *   npm run users -- reset <nome-utente>
 * Per add e reset viene generata una password casuale, stampata a video.
 * Usa lo stesso database del server (DATA_DIR / SQLITE_FILE / DATABASE_URL).
 */
const crypto = require('crypto');
const db = require('../lib/db');
const auth = require('../lib/auth');

(async () => {
  const [cmd, name, role = 'admin'] = process.argv.slice(2);
  await db.init();
  try {
    if (cmd === 'list') {
      const list = await auth.listUsers();
      if (!list.length) console.log('Nessun utente.');
      for (const u of list) console.log(`${u.username.padEnd(24)} ${u.role.padEnd(8)} ${u.active ? 'attivo' : 'disattivato'}  ${u.name}`);
    } else if ((cmd === 'add' || cmd === 'reset') && name) {
      const password = crypto.randomBytes(9).toString('base64url');
      if (cmd === 'add') {
        await auth.createUser({ username: name, name, role, password });
        console.log(`Creato "${auth.cleanUsername(name)}" (${role}).`);
      } else {
        const u = (await auth.listUsers()).find((x) => x.username === auth.cleanUsername(name));
        if (!u) throw new Error(`utente "${name}" non trovato`);
        await auth.updateUser(u.id, { active: true, password });
        console.log(`Password di "${u.username}" reimpostata; account riattivato e sessioni chiuse.`);
      }
      console.log(`Password: ${password}\n(cambiala dopo l'accesso, dalla pagina "Il mio account")`);
    } else {
      console.log('Uso: npm run users -- list | add <nome-utente> [admin|editor|viewer] | reset <nome-utente>');
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('Errore:', err.code || err.message);
    process.exitCode = 1;
  } finally {
    await db.close();
  }
})();
