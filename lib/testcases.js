'use strict';

// Gestione casi di test: modelli per criterio WCAG, ID univoci, esecuzioni.
require('../public/wcag-data.js');
const { CRITERIA } = globalThis.WCAG_DATA;
const db = require('./db');

const STATUSES = ['not_run', 'pass', 'fail', 'blocked', 'na'];
const SEVERITIES = ['critical', 'serious', 'moderate', 'minor'];
const tcTable = db.collection('testcases', { columns: (t) => ({ status: t.status, ts: t.createdAt }) });

// Step specifici per i criteri che richiedono più lavoro manuale: [italiano, inglese].
const STEPS = {
  '1.1.1': [['Individua tutte le immagini, icone e grafici della pagina', 'Ispeziona il testo alternativo (alt, aria-label) di ciascuno', 'Verifica che descriva contenuto o funzione; che le immagini decorative abbiano alt=""'],
    ['Find all images, icons and charts on the page', 'Inspect each text alternative (alt, aria-label)', 'Check it describes content or purpose; decorative images use alt=""']],
  '1.3.1': [['Apri il pannello delle intestazioni del lettore di schermo (NVDA: Ins+F7)', 'Confronta titoli, elenchi, tabelle e landmark con la struttura visiva', 'Verifica che i gruppi di campi abbiano fieldset/legend'],
    ['Open the screen reader elements list (NVDA: Ins+F7)', 'Compare headings, lists, tables and landmarks with the visual structure', 'Check that field groups use fieldset/legend']],
  '1.3.2': [['Disattiva i fogli di stile o naviga con lo screen reader (freccia giù)', 'Leggi il contenuto in sequenza'], ['Disable stylesheets or browse with a screen reader (down arrow)', 'Read the content in sequence']],
  '1.4.1': [['Attiva la simulazione in scala di grigi (DevTools > Rendering)', 'Controlla link nel testo, errori dei moduli, stati e legende dei grafici'], ['Enable greyscale emulation (DevTools > Rendering)', 'Check inline links, form errors, states and chart legends']],
  '1.4.3': [['Individua testo su immagini, gradienti e negli stati hover/focus/disabilitato', 'Misura il contrasto con il verificatore contrasto dello strumento'], ['Find text over images, gradients and in hover/focus/disabled states', 'Measure contrast with the tool\'s contrast checker']],
  '1.4.4': [['Imposta lo zoom del browser al 200%', 'Scorri tutta la pagina e apri menu e modali'], ['Set browser zoom to 200%', 'Scroll the whole page and open menus and dialogs']],
  '1.4.10': [['Imposta la finestra a 1280px di larghezza', 'Imposta lo zoom al 400%', 'Scorri tutta la pagina in verticale'], ['Set the window to 1280px wide', 'Set zoom to 400%', 'Scroll the whole page vertically']],
  '1.4.11': [['Individua bordi dei campi, icone, focus e parti di grafici', 'Misura il contrasto rispetto ai colori adiacenti'], ['Find field borders, icons, focus indicators and chart parts', 'Measure contrast against adjacent colours']],
  '1.4.12': [['Applica un bookmarklet di spaziatura del testo (WCAG 1.4.12)', 'Controlla pulsanti, menu e riquadri a dimensione fissa'], ['Apply a text-spacing bookmarklet (WCAG 1.4.12)', 'Check buttons, menus and fixed-size boxes']],
  '1.4.13': [['Passa il mouse o porta il focus su elementi con tooltip/menu', 'Premi Esc', 'Sposta il puntatore sopra il contenuto comparso'], ['Hover or focus elements with tooltips/menus', 'Press Esc', 'Move the pointer over the revealed content']],
  '2.1.1': [['Scollega il mouse', 'Naviga con Tab/Shift+Tab, Invio, Spazio e frecce', 'Usa menu, modali, slider, carousel e moduli'], ['Put the mouse aside', 'Navigate with Tab/Shift+Tab, Enter, Space and arrows', 'Operate menus, dialogs, sliders, carousels and forms']],
  '2.1.2': [['Naviga con Tab attraverso tutti i componenti, inclusi video e iframe', 'Prova a uscire da ciascuno con Tab, Shift+Tab ed Esc'], ['Tab through all components, including videos and iframes', 'Try to leave each one with Tab, Shift+Tab and Esc']],
  '2.4.1': [['Carica la pagina e premi Tab una volta', 'Attiva il link "Vai al contenuto"'], ['Load the page and press Tab once', 'Activate the "Skip to content" link']],
  '2.4.3': [['Naviga con Tab dall\'inizio alla fine', 'Apri una modale e verifica dove si trova il focus', 'Chiudi la modale e verifica che il focus torni al pulsante di apertura'], ['Tab from start to end', 'Open a dialog and check where focus is', 'Close the dialog and check focus returns to the trigger']],
  '2.4.4': [['Elenca i link con lo screen reader (NVDA: Ins+F7)', 'Leggi ogni link fuori contesto'], ['List links with a screen reader (NVDA: Ins+F7)', 'Read each link out of context']],
  '2.4.6': [['Leggi tutte le intestazioni e le etichette dei campi'], ['Read all headings and field labels']],
  '2.4.7': [['Naviga con Tab su tutti gli elementi interattivi', 'Osserva l\'indicatore di focus su ciascuno'], ['Tab through all interactive elements', 'Watch the focus indicator on each one']],
  '3.3.1': [['Invia il modulo vuoto o con dati errati', 'Ascolta con lo screen reader cosa viene annunciato', 'Controlla il testo dei messaggi di errore'], ['Submit the form empty or with invalid data', 'Listen to what the screen reader announces', 'Check the error message text']],
  '3.3.2': [['Controlla ogni campo del modulo', 'Verifica etichette visibili e indicazioni sul formato'], ['Check every form field', 'Verify visible labels and format hints']],
  '4.1.2': [['Avvia uno screen reader (NVDA o VoiceOver)', 'Porta il focus su ogni componente personalizzato (tab, accordion, menu, switch)', 'Cambia il loro stato'], ['Start a screen reader (NVDA or VoiceOver)', 'Focus each custom widget (tabs, accordions, menus, switches)', 'Change their state']],
  '4.1.3': [['Avvia uno screen reader', 'Esegui azioni che producono messaggi (aggiungi al carrello, ricerca, invio modulo)', 'Ascolta se il messaggio viene annunciato senza spostare il focus'], ['Start a screen reader', 'Perform actions that produce messages (add to cart, search, submit)', 'Listen for the message being announced without moving focus']],
};

// Numerazione progressiva atomica nel database: riserva n ID consecutivi.
async function reserveIds(n) {
  const first = await db.nextSeq('testcase', n);
  return Array.from({ length: n }, (_, i) => 'TC-' + String(first + i).padStart(4, '0'));
}

function fromTemplate(criterion, { url = '', project = '', release = '', lang = 'it' } = {}) {
  const c = CRITERIA[criterion];
  const L = lang === 'en' ? 1 : 0;
  const t = c[lang === 'en' ? 'en' : 'it'];
  const specific = STEPS[criterion] ? STEPS[criterion][L] : [t.check];
  const steps = [
    (lang === 'en' ? 'Open ' : 'Apri ') + (url || (lang === 'en' ? 'the page under test' : 'la pagina da testare')),
    ...specific,
  ];
  return {
    criterion,
    title: `${criterion} ${t.name}`,
    level: c.level,
    severity: c.level === 'A' ? 'serious' : 'moderate',
    preconditions: lang === 'en'
      ? `Page reachable${url ? ' at ' + url : ''}. Browser and assistive technology from the environment field available.`
      : `Pagina raggiungibile${url ? ' all\'indirizzo ' + url : ''}. Browser e tecnologia assistiva indicati nell'ambiente disponibili.`,
    steps,
    expected: t.check,
    url, project, release,
  };
}

function normalize(input, existing = {}, evidenceOk = new Set()) {
  const out = { ...existing };
  const str = (v, max = 4000) => (typeof v === 'string' ? v.slice(0, max) : undefined);
  for (const k of ['title', 'preconditions', 'expected', 'actual', 'environment', 'tester', 'url', 'project', 'release', 'notes', 'defect']) {
    const v = str(input[k]);
    if (v !== undefined) out[k] = v;
  }
  if (typeof input.criterion === 'string' && CRITERIA[input.criterion]) out.criterion = input.criterion;
  if (Array.isArray(input.steps)) out.steps = input.steps.map((s) => String(s).slice(0, 1000)).filter(Boolean).slice(0, 50);
  if (STATUSES.includes(input.status)) out.status = input.status;
  if (SEVERITIES.includes(input.severity)) out.severity = input.severity;
  if (typeof input.executedAt === 'string' && !Number.isNaN(Date.parse(input.executedAt))) out.executedAt = new Date(input.executedAt).toISOString();
  if (Array.isArray(input.evidence)) {
    out.evidence = input.evidence.filter((e) => e && (typeof e.text === 'string' || evidenceOk.has(e.file)))
      .map((e) => ({ file: e.file && evidenceOk.has(e.file) ? e.file : undefined, mime: e.mime, name: str(e.name, 200), text: str(e.text, 2000) }))
      .slice(0, 30);
  }
  if (typeof input.scanId === 'string' && db.isSafeId(input.scanId)) out.scanId = input.scanId;
  return out;
}

const evidenceOf = (input) => db.existingEvidence(Array.isArray(input.evidence) ? input.evidence.map((e) => e && e.file) : []);

const api = {
  list: (filter = {}) => tcTable.list({ project: filter.project, release: filter.release, status: filter.status }),
  get: (id) => tcTable.get(id),
  async create(input, by = '') {
    const now = new Date().toISOString();
    const row = normalize(input, { status: 'not_run', steps: [], evidence: [], history: [], createdAt: now, updatedAt: now, severity: 'moderate' }, await evidenceOf(input));
    if (by) row.createdBy = row.updatedBy = String(by).slice(0, 120);
    if (!row.criterion) throw Object.assign(new Error('bad_criterion'), { userFacing: true, code: 'bad_criterion' });
    [row.id] = await reserveIds(1);
    await tcTable.put(row);
    return row;
  },
  async generate({ criteria, url, project, release, lang, by = '' }) {
    const existing = await tcTable.list({ project, release });
    // Campo omesso = tutti i criteri; lista (anche vuota) = solo quelli indicati.
    const list = (Array.isArray(criteria) ? criteria : Object.keys(CRITERIA)).filter((c) => CRITERIA[c]);
    const now = new Date().toISOString();
    // Non duplicare: stesso criterio, stessa pagina, stesso progetto/release
    const todo = [...new Set(list)].filter((c) => !existing.some((r) => r.criterion === c && (r.url || '') === (url || '') && (r.project || '') === (project || '') && (r.release || '') === (release || '')));
    if (!todo.length) return [];
    const ids = await reserveIds(todo.length);
    const created = todo.map((c, i) => ({ id: ids[i], status: 'not_run', evidence: [], history: [], createdAt: now, updatedAt: now, ...fromTemplate(c, { url, project, release, lang }), ...(by ? { createdBy: String(by).slice(0, 120) } : {}) }));
    await tcTable.putMany(created);
    return created;
  },
  async update(id, input, by = '') {
    const prev = await tcTable.get(id);
    if (!prev) return null;
    const next = normalize(input, prev, await evidenceOf(input));
    next.updatedAt = new Date().toISOString();
    if (by) next.updatedBy = String(by).slice(0, 120);
    // Storico delle esecuzioni: registra quando cambia esito o data di esecuzione
    const execChanged = typeof input.executedAt === 'string' && next.executedAt !== prev.executedAt;
    if (STATUSES.includes(input.status) && input.status !== 'not_run' && (input.status !== prev.status || execChanged)) {
      next.executedAt = next.executedAt || new Date().toISOString();
      next.history = [...(prev.history || []), { status: next.status, actual: next.actual || '', tester: next.tester || '', environment: next.environment || '', executedAt: next.executedAt, ...(by ? { by: String(by).slice(0, 120) } : {}) }].slice(-50);
    }
    await tcTable.put(next);
    return next;
  },
  remove: (id) => tcTable.remove(id),
  removeDemo: () => tcTable.removeWhere({ demo: true }),
  async bulkInsert(list) { // usato dai dati dimostrativi
    const ids = await reserveIds(list.length);
    list.forEach((r, i) => { r.id = ids[i]; });
    await tcTable.putMany(list);
  },
};

module.exports = { ...api, STATUSES, SEVERITIES, fromTemplate };
