'use strict';

/*
 * Documenti collegati alla pagina (PDF, Word, Excel, PowerPoint, OpenDocument…).
 * I PDF vengono scaricati (dal browser della scansione, quindi con gli stessi controlli di rete)
 * e analizzati con pdf-lib: tag di struttura, lingua, titolo, testo reale (non solo immagini),
 * permessi per le tecnologie assistive. Gli altri formati vanno verificati a mano.
 */
const { PDFDocument, PDFName, PDFDict, PDFArray, PDFBool, PDFNumber, PDFString, PDFHexString, PDFRawStream, decodePDFRawStream } = require('pdf-lib');

const MAX_DOCS = Number(process.env.MAX_LINKED_DOCS || 10);
const MAX_BYTES = Number(process.env.MAX_LINKED_DOC_MB || 20) * 1024 * 1024;
const DOC_EXT = /\.(pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|epub)$/i;

const H = (slug) => `https://www.w3.org/WAI/WCAG22/Understanding/${slug}.html`;
const RULES = {
  'pdf-untagged': {
    impact: 'serious', criteria: ['1.3.1'], helpUrl: 'https://www.w3.org/WAI/WCAG22/Techniques/pdf/PDF9',
    it: { title: 'PDF collegato senza tag di struttura', description: 'Il PDF non è "taggato": titoli, elenchi, tabelle e ordine di lettura non sono disponibili per gli screen reader. Esportalo dall\'applicazione di origine con l\'opzione "PDF accessibile/taggato".' },
    en: { title: 'Linked PDF has no structure tags', description: 'The PDF is not tagged: headings, lists, tables and reading order are not available to screen readers. Export it from the source application with the "accessible/tagged PDF" option.' },
  },
  'pdf-image-only': {
    impact: 'critical', criteria: ['1.1.1', '1.4.5'], helpUrl: 'https://www.w3.org/WAI/WCAG22/Techniques/pdf/PDF7',
    it: { title: 'PDF collegato composto solo da immagini (scansione)', description: 'Le pagine non contengono testo reale, solo immagini: gli screen reader non possono leggerlo e il testo non si può selezionare o ingrandire. Serve il documento originale o almeno il riconoscimento del testo (OCR) e i tag.' },
    en: { title: 'Linked PDF contains only images (scan)', description: 'The pages contain no real text, only images: screen readers cannot read it and text cannot be selected or enlarged. Provide the original document, or at least OCR plus tags.' },
  },
  'pdf-no-lang': {
    impact: 'serious', criteria: ['3.1.1'], helpUrl: 'https://www.w3.org/WAI/WCAG22/Techniques/pdf/PDF16',
    it: { title: 'PDF collegato senza lingua del documento', description: 'Il PDF non dichiara la lingua (voce /Lang): gli screen reader potrebbero leggerlo con la pronuncia sbagliata. Imposta la lingua nelle proprietà del documento.' },
    en: { title: 'Linked PDF has no document language', description: 'The PDF does not declare its language (/Lang entry): screen readers may read it with the wrong pronunciation. Set the language in the document properties.' },
  },
  'pdf-no-title': {
    impact: 'moderate', criteria: ['2.4.2'], helpUrl: 'https://www.w3.org/WAI/WCAG22/Techniques/pdf/PDF18',
    it: { title: 'PDF collegato senza titolo', description: 'Il PDF non ha un titolo nei metadati: la finestra e gli screen reader mostrano solo il nome del file. Imposta il titolo nelle proprietà del documento.' },
    en: { title: 'Linked PDF has no title', description: 'The PDF has no title in its metadata: the window and screen readers show only the file name. Set the title in the document properties.' },
  },
  'pdf-title-hidden': {
    impact: 'minor', criteria: ['2.4.2'], helpUrl: 'https://www.w3.org/WAI/WCAG22/Techniques/pdf/PDF18',
    it: { title: 'PDF collegato: il titolo non viene mostrato al posto del nome del file', description: 'Il titolo esiste ma il documento non chiede di mostrarlo (DisplayDocTitle): i lettori PDF mostrano il nome del file. Attiva "Mostra titolo documento" nelle opzioni di apertura.' },
    en: { title: 'Linked PDF: title is not shown instead of the file name', description: 'A title exists but the document does not ask to display it (DisplayDocTitle): PDF readers show the file name. Enable "Show document title" in the initial view options.' },
  },
  'pdf-access-blocked': {
    impact: 'serious', criteria: ['1.3.1', '4.1.2'], helpUrl: 'https://www.w3.org/WAI/WCAG22/Techniques/pdf/PDF9',
    it: { title: 'PDF collegato protetto: blocca le tecnologie assistive', description: 'Le impostazioni di sicurezza del PDF non permettono l\'estrazione del contenuto per l\'accessibilità: gli screen reader potrebbero non leggerlo. Consenti "accesso al contenuto per l\'accessibilità".' },
    en: { title: 'Linked PDF is protected: it blocks assistive technologies', description: 'The PDF security settings do not allow content extraction for accessibility: screen readers may not read it. Allow "content access for accessibility".' },
  },
  'doc-manual-check': {
    impact: 'moderate', criteria: ['1.1.1', '1.3.1', '2.4.2', '3.1.1'], helpUrl: 'https://www.w3.org/WAI/WCAG22/Understanding/non-text-content.html',
    it: { title: 'Documento collegato da verificare a mano', description: 'Il documento non è stato analizzato automaticamente (formato Office/OpenDocument, troppo grande, oltre il limite o non scaricabile). Verifica titoli e struttura, testi alternativi delle immagini, lingua, titolo del documento e contrasto, ad esempio con il verificatore di accessibilità di Word/Acrobat.' },
    en: { title: 'Linked document to check manually', description: 'The document was not analysed automatically (Office/OpenDocument format, too large, over the limit or not downloadable). Check headings and structure, image alt text, language, document title and contrast, e.g. with the Word/Acrobat accessibility checker.' },
  },
};

function describe(id, d = {}, lang) {
  const it = lang === 'it';
  const meta = [d.file, d.pages ? (it ? `${d.pages} pagine` : `${d.pages} pages`) : '', d.size ? `${(Number(d.size) / 1048576).toFixed(1)} MB` : ''].filter(Boolean).join(' · ');
  if (id === 'doc-manual-check') {
    const why = { office: it ? 'formato non analizzabile automaticamente' : 'format not analysed automatically', too_big: it ? 'file troppo grande' : 'file too large',
      limit: it ? 'oltre il numero massimo di documenti analizzati' : 'over the maximum number of documents analysed', error: it ? 'non scaricabile o non valido' : 'not downloadable or invalid' }[d.reason] || '';
    return `${meta}${why ? ' – ' + why : ''}`;
  }
  return meta;
}

// --- Analisi di un PDF -----------------------------------------------------------------
const text = (v) => (v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : null);
function rawStreamText(stream) {
  try {
    if (!(stream instanceof PDFRawStream)) return '';
    const bytes = stream.dict.get(PDFName.of('Filter')) ? decodePDFRawStream(stream).decode() : stream.contents;
    return Buffer.from(bytes).toString('utf8');
  } catch { return ''; }
}

async function analyzePdf(buffer) {
  const doc = await PDFDocument.load(buffer, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  const cat = doc.catalog;
  const out = { pages: doc.getPageCount(), encrypted: doc.isEncrypted };
  // Tag di struttura
  const struct = cat.lookupMaybe(PDFName.of('StructTreeRoot'), PDFDict);
  const markInfo = cat.lookupMaybe(PDFName.of('MarkInfo'), PDFDict);
  const marked = markInfo ? markInfo.lookupMaybe(PDFName.of('Marked'), PDFBool) : null;
  out.tagged = !!struct && (!marked || marked.asBoolean() !== false);
  // Lingua e titolo (con cifratura le stringhe non sono leggibili: non si valutano)
  if (!out.encrypted) {
    const langObj = cat.lookup(PDFName.of('Lang'));
    const lang = text(langObj);
    out.lang = lang && lang.trim() ? lang.trim().slice(0, 20) : null;
    let title = null;
    try { title = doc.getTitle() || null; } catch { /* ok */ }
    if (!title) {
      const xmp = rawStreamText(cat.lookup(PDFName.of('Metadata')));
      const m = /<dc:title>[\s\S]*?<rdf:li[^>]*>([^<]+)<\/rdf:li>/.exec(xmp);
      if (m && m[1].trim()) title = m[1].trim();
    }
    out.title = title ? title.slice(0, 200) : null;
    const vp = cat.lookupMaybe(PDFName.of('ViewerPreferences'), PDFDict);
    const ddt = vp ? vp.lookupMaybe(PDFName.of('DisplayDocTitle'), PDFBool) : null;
    out.displayTitle = !!(ddt && ddt.asBoolean());
  }
  // Permessi: bit 10 (512) = estrazione per l'accessibilità (revisione 3+); revisione 2: bit 5 (16) copia
  out.accessAllowed = true;
  if (out.encrypted) {
    try {
      const enc = doc.context.lookup(doc.context.trailerInfo.Encrypt, PDFDict);
      const p = enc.lookupMaybe(PDFName.of('P'), PDFNumber);
      const r = enc.lookupMaybe(PDFName.of('R'), PDFNumber);
      if (p) {
        const perms = p.asNumber() >>> 0;
        out.accessAllowed = (r && r.asNumber() >= 3) ? !!(perms & 512) : !!(perms & 16);
      }
    } catch { /* ok */ }
  }
  // Testo reale o solo immagini: font e immagini nelle risorse delle prime pagine (anche nei Form XObject)
  let fonts = 0;
  let images = 0;
  const visit = (res, depth) => {
    if (!(res instanceof PDFDict) || depth > 2) return;
    const f = res.lookupMaybe(PDFName.of('Font'), PDFDict);
    if (f) fonts += f.keys().length;
    const xo = res.lookupMaybe(PDFName.of('XObject'), PDFDict);
    if (xo) {
      for (const k of xo.keys()) {
        const obj = xo.lookup(k);
        const dict = obj && obj.dict ? obj.dict : obj instanceof PDFDict ? obj : null;
        if (!dict) continue;
        const sub = dict.lookup(PDFName.of('Subtype'));
        if (sub === PDFName.of('Image')) images++;
        else if (sub === PDFName.of('Form')) visit(dict.lookup(PDFName.of('Resources')), depth + 1);
      }
    }
  };
  for (const p of doc.getPages().slice(0, 8)) {
    try { visit(p.node.Resources(), 0); } catch { /* pagina non leggibile */ }
  }
  out.hasText = fonts > 0;
  out.imageOnly = fonts === 0 && images > 0;
  return out;
}

// --- Documenti collegati alla pagina ----------------------------------------------------
async function linkedDocuments(page) {
  return page.evaluate((extSrc) => {
    const ext = new RegExp(extSrc, 'i');
    const seen = new Map();
    for (const a of document.querySelectorAll('a[href]')) {
      let url;
      try { url = new URL(a.getAttribute('href'), document.baseURI); } catch { continue; }
      if (!/^https?:$/.test(url.protocol)) continue;
      const type = (a.getAttribute('type') || '').toLowerCase();
      const m = ext.exec(url.pathname) || (type === 'application/pdf' ? [null, 'pdf'] : null);
      if (!m) continue;
      url.hash = '';
      const key = url.href;
      const entry = seen.get(key) || { url: key, ext: m[1].toLowerCase(), links: [] };
      if (entry.links.length < 5) {
        const h = a.outerHTML;
        entry.links.push({ selector: window.__a11y.cssPath(a), html: h.length > 500 ? h.slice(0, 500) + '…' : h, text: (a.innerText || a.getAttribute('aria-label') || '').trim().slice(0, 120) });
      }
      seen.set(key, entry);
    }
    return [...seen.values()].slice(0, 100);
  }, DOC_EXT.source).catch(() => []);
}

async function download(context, url) {
  const res = await context.request.get(url, { timeout: 25000, maxRedirects: 5, failOnStatusCode: false });
  if (!res.ok()) throw Object.assign(new Error('http ' + res.status()), { reason: 'error' });
  const len = Number(res.headers()['content-length'] || 0);
  if (len > MAX_BYTES) throw Object.assign(new Error('too big'), { reason: 'too_big', size: len });
  const body = await res.body();
  if (body.length > MAX_BYTES) throw Object.assign(new Error('too big'), { reason: 'too_big', size: body.length });
  return body;
}

/**
 * Analizza i documenti collegati e restituisce { documents, rules } dove rules sono regole
 * nel formato del report (violazioni e verifiche manuali) con i link come elementi.
 * opts.assertUrl: controllo dell'indirizzo prima del download (protezione SSRF).
 */
async function checkDocuments(page, context, { assertUrl = async () => {}, makeRule } = {}) {
  const docs = await linkedDocuments(page);
  const documents = [];
  const hits = {}; // ruleId → nodi
  const hit = (id, doc, detail) => { (hits[id] = hits[id] || []).push(...doc.links.map((l) => ({ selector: l.selector, html: l.html, detail: { url: doc.url, file: fileName(doc.url), ...detail } }))); };
  let analysed = 0;
  for (const d of docs) {
    const entry = { url: d.url, type: d.ext, links: d.links.length, status: 'manual' };
    documents.push(entry);
    if (d.ext !== 'pdf') { hit('doc-manual-check', d, { reason: 'office' }); continue; }
    if (analysed >= MAX_DOCS) { entry.status = 'skipped'; hit('doc-manual-check', d, { reason: 'limit' }); continue; }
    analysed++;
    try {
      await assertUrl(d.url);
      const buf = await download(context, d.url);
      if (buf.subarray(0, 1024).indexOf('%PDF') < 0) throw Object.assign(new Error('not a pdf'), { reason: 'error' });
      const r = await analyzePdf(buf);
      Object.assign(entry, { status: 'ok', size: buf.length, ...r });
      const det = { pages: String(r.pages), size: String(buf.length) };
      if (!r.tagged) hit('pdf-untagged', d, det);
      if (r.imageOnly) hit('pdf-image-only', d, det);
      if (!r.accessAllowed) hit('pdf-access-blocked', d, det);
      if (!r.encrypted) {
        if (!r.lang) hit('pdf-no-lang', d, det);
        if (!r.title) hit('pdf-no-title', d, det);
        else if (!r.displayTitle) hit('pdf-title-hidden', d, det);
      }
    } catch (err) {
      entry.status = 'error';
      entry.error = err.reason === 'too_big' ? 'too_big' : err.code === 'private_host' ? 'private_host' : 'download';
      if (err.size) entry.size = err.size;
      hit('doc-manual-check', d, { reason: err.reason === 'too_big' ? 'too_big' : 'error' });
    }
  }
  const INCOMPLETE = new Set(['doc-manual-check', 'pdf-title-hidden']);
  const rules = Object.entries(hits).map(([id, nodes]) => makeRule(id, INCOMPLETE.has(id) ? 'incomplete' : 'violation', nodes));
  return { documents, rules };
}

const fileName = (u) => { try { return decodeURIComponent(new URL(u).pathname.split('/').pop()) || u; } catch { return u; } };

module.exports = { RULES, describe, analyzePdf, checkDocuments, linkedDocuments, DOC_EXT };
