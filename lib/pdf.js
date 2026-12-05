'use strict';

// Creazione diretta del PDF del report con il browser già usato per le scansioni.
// L'HTML arriva dall'interfaccia: JavaScript disattivato e nessuna richiesta di rete
// (sono ammesse solo immagini incorporate data:), così il contenuto non può caricare nulla.
const { getBrowser } = require('./browser');

const MAX_HTML = 20 * 1024 * 1024;

async function htmlToPdf(html, { lang = 'it', footer = '' } = {}) {
  if (typeof html !== 'string' || !html.length || html.length > MAX_HTML) {
    throw Object.assign(new Error('bad_html'), { userFacing: true, code: 'pdf_fail' });
  }
  const browser = await getBrowser('chromium');
  const context = await browser.newContext({ javaScriptEnabled: false, locale: lang === 'en' ? 'en-GB' : 'it-IT', colorScheme: 'light' });
  try {
    await context.route('**/*', (route) => (route.request().url().startsWith('data:') ? route.continue() : route.abort()));
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: 'load', timeout: 30000 });
    await page.emulateMedia({ media: 'print', colorScheme: 'light' });
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    return await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '14mm', bottom: '16mm', left: '12mm', right: '12mm' },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `<div style="font-size:8px;width:100%;padding:0 12mm;color:#555;display:flex;justify-content:space-between;font-family:sans-serif">
        <span>${esc(String(footer).slice(0, 200))}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
      tagged: true,
      outline: true,
    });
  } finally {
    await context.close().catch(() => {});
  }
}

module.exports = { htmlToPdf };
