'use strict';

/*
 * Testo estraibile nelle pagine di un PDF (senza librerie di rendering).
 * Legge i flussi di contenuto di ogni pagina (e dei Form XObject disegnati con "Do") e conta:
 * - i glifi mostrati con gli operatori di testo (Tj, TJ, ', ") con un font da cui si può
 *   ricavare il testo (ToUnicode o codifica non "Identity");
 * - le immagini effettivamente disegnate (XObject Image e immagini inline).
 * Un font dichiarato nelle risorse ma mai usato non conta come testo.
 */
const { PDFName, PDFDict, PDFArray, PDFRawStream, decodePDFRawStream } = require('pdf-lib');

const MAX_PAGES = Number(process.env.MAX_PDF_TEXT_PAGES || 50);
const MAX_DECODED = 40 * 1024 * 1024; // byte decodificati per documento
const N = (s) => PDFName.of(s);

const isWs = (c) => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
const isDelim = (c) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
const NUM = /^[+-]?(\d+\.?\d*|\.\d+)$/;
const ESC = { n: 10, r: 13, t: 9, b: 8, f: 12 };

// Scorre un flusso di contenuto chiamando onOp(operatore, operandi)
function scanContent(s, onOp) {
  const n = s.length;
  const stack = [[]]; // operandi; gli array [ ] e i dizionari << >> annidati
  const push = (v) => stack[stack.length - 1].push(v);
  let i = 0;
  while (i < n) {
    const c = s.charCodeAt(i);
    if (isWs(c)) { i++; continue; }
    if (c === 37) { while (i < n && s[i] !== '\n' && s[i] !== '\r') i++; continue; } // commento
    if (c === 40) { // stringa letterale
      const out = [];
      let depth = 1;
      let j = i + 1;
      while (j < n) {
        const ch = s[j];
        if (ch === '\\') {
          const nx = s[j + 1];
          if (nx >= '0' && nx <= '7') {
            let k = j + 1; let oct = '';
            while (k < j + 4 && s[k] >= '0' && s[k] <= '7') oct += s[k++];
            out.push(parseInt(oct, 8) & 255); j = k; continue;
          }
          if (nx === '\r' || nx === '\n') { j += 2; if (nx === '\r' && s[j] === '\n') j++; continue; }
          out.push(ESC[nx] !== undefined ? ESC[nx] : (nx || '').charCodeAt(0)); j += 2; continue;
        }
        if (ch === '(') depth++;
        else if (ch === ')' && --depth === 0) break;
        out.push(ch.charCodeAt(0)); j++;
      }
      push({ str: out }); i = j + 1; continue;
    }
    if (c === 60) {
      if (s[i + 1] === '<') { stack.push([]); i += 2; continue; }
      const j = s.indexOf('>', i);
      const end = j < 0 ? n : j;
      let hex = s.slice(i + 1, end).replace(/[^0-9a-fA-F]/g, '');
      if (hex.length % 2) hex += '0';
      const out = [];
      for (let k = 0; k < hex.length; k += 2) out.push(parseInt(hex.substr(k, 2), 16));
      push({ str: out }); i = end + 1; continue;
    }
    if (c === 62) { if (s[i + 1] === '>') { const d = stack.length > 1 ? stack.pop() : []; push({ dict: d }); i += 2; } else i++; continue; }
    if (c === 91) { stack.push([]); i++; continue; }
    if (c === 93) { const a = stack.length > 1 ? stack.pop() : []; push({ arr: a }); i++; continue; }
    if (c === 123 || c === 125 || c === 41) { i++; continue; }
    if (c === 47) { // nome
      let j = i + 1;
      while (j < n && !isWs(s.charCodeAt(j)) && !isDelim(s.charCodeAt(j))) j++;
      push({ name: s.slice(i + 1, j) }); i = j; continue;
    }
    let j = i;
    while (j < n && !isWs(s.charCodeAt(j)) && !isDelim(s.charCodeAt(j))) j++;
    if (j === i) { i++; continue; }
    const w = s.slice(i, j);
    i = j;
    if (NUM.test(w)) { push({ num: true }); continue; }
    if (w === 'true' || w === 'false' || w === 'null') { push({ other: true }); continue; }
    if (w === 'ID') { // dati binari di un'immagine inline: salta fino a "EI"
      const re = /\sEI(?=\s|$)/g;
      re.lastIndex = i + 1;
      const m = re.exec(s);
      i = m ? m.index + 3 : n;
      stack.length = 1; stack[0] = [];
      onOp('inline-image', []);
      continue;
    }
    const ops = stack.length === 1 ? stack[0] : stack.flat();
    stack.length = 1; stack[0] = [];
    onOp(w, ops);
  }
}

function decodeStream(obj, budget) {
  if (!(obj instanceof PDFRawStream)) return null;
  const bytes = obj.dict.get(N('Filter')) ? decodePDFRawStream(obj).decode() : obj.contents;
  budget.used += bytes.length;
  if (budget.used > MAX_DECODED) throw new Error('budget');
  return Buffer.from(bytes).toString('latin1');
}

// Si può ricavare il testo dai codici di questo font?
function fontInfo(dict) {
  if (!(dict instanceof PDFDict)) return { extractable: false, twoByte: false };
  const sub = dict.lookup(N('Subtype'));
  const twoByte = sub === N('Type0');
  if (dict.has(N('ToUnicode'))) return { extractable: true, twoByte };
  if (!twoByte) return { extractable: true, twoByte }; // codifiche standard (WinAnsi, MacRoman, Differences…)
  const enc = dict.lookup(N('Encoding'));
  const identity = enc === N('Identity-H') || enc === N('Identity-V') || !(enc instanceof PDFName);
  return { extractable: !identity, twoByte };
}

function countGlyphs(bytes, twoByte) {
  let g = 0;
  if (twoByte) { for (let k = 0; k + 1 < bytes.length; k += 2) if (bytes[k] || bytes[k + 1]) g++; return g; }
  for (const b of bytes) if (!(b === 32 || b === 0 || b === 9 || b === 10 || b === 13)) g++;
  return g;
}

function scanStream(content, resources, stats, budget, depth, seen) {
  const res = resources instanceof PDFDict ? resources : null;
  const fonts = res ? res.lookupMaybe(N('Font'), PDFDict) : null;
  const xobjects = res ? res.lookupMaybe(N('XObject'), PDFDict) : null;
  const fontCache = new Map();
  let font = { extractable: false, twoByte: false };
  const show = (strs) => {
    for (const s of strs) {
      const g = countGlyphs(s, font.twoByte);
      if (!g) continue;
      if (font.extractable) stats.glyphs += g; else stats.unmapped += g;
    }
  };
  scanContent(content, (op, args) => {
    if (op === 'Tf') {
      const nm = args.find((a) => a.name);
      if (!nm) return;
      if (!fontCache.has(nm.name)) fontCache.set(nm.name, fontInfo(fonts ? fonts.lookup(N(nm.name)) : null));
      font = fontCache.get(nm.name);
    } else if (op === 'Tj' || op === '\'' || op === '"') {
      show(args.filter((a) => a.str).slice(-1).map((a) => a.str));
    } else if (op === 'TJ') {
      const arr = args.find((a) => a.arr);
      show((arr ? arr.arr : args).filter((a) => a.str).map((a) => a.str));
    } else if (op === 'inline-image') {
      stats.images++;
    } else if (op === 'Do' && xobjects) {
      const nm = args.find((a) => a.name);
      if (!nm) return;
      const xo = xobjects.lookup(N(nm.name));
      if (!(xo instanceof PDFRawStream)) return;
      const sub = xo.dict.lookup(N('Subtype'));
      if (sub === N('Image')) stats.images++;
      else if (sub === N('Form') && depth < 4 && !seen.has(xo)) {
        seen.add(xo);
        const inner = decodeStream(xo, budget);
        if (inner != null) scanStream(inner, xo.dict.lookup(N('Resources')) || res, stats, budget, depth + 1, seen);
      }
    }
  });
}

/**
 * Analizza le pagine (fino a MAX_PAGES). Restituisce
 * { checked, text: [n pagina…], imageOnly: [n…], unmapped: [n…], unreadable: [n…] }
 * dove "imageOnly" sono le pagine con immagini e senza testo estraibile e "unmapped" quelle con
 * glifi da cui non si ricava il testo (font senza ToUnicode).
 */
function pdfTextByPage(doc) {
  const out = { checked: 0, text: [], imageOnly: [], unmapped: [], empty: [], unreadable: [] };
  const budget = { used: 0 };
  const pages = doc.getPages().slice(0, MAX_PAGES);
  pages.forEach((p, idx) => {
    const num = idx + 1;
    out.checked++;
    const stats = { glyphs: 0, unmapped: 0, images: 0 };
    try {
      const contents = p.node.Contents();
      const list = contents instanceof PDFArray ? contents.asArray().map((x) => doc.context.lookup(x)) : [contents];
      const content = list.map((s) => decodeStream(s, budget) || '').join('\n');
      scanStream(content, p.node.Resources(), stats, budget, 0, new Set());
    } catch { out.unreadable.push(num); return; }
    if (stats.glyphs > 0) out.text.push(num);
    else if (stats.unmapped > 0) out.unmapped.push(num);
    else if (stats.images > 0) out.imageOnly.push(num);
    else out.empty.push(num);
  });
  return out;
}

module.exports = { pdfTextByPage, scanContent, fontInfo };
