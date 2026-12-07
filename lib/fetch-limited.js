'use strict';

/*
 * Download con limite di dimensione applicato DURANTE il trasferimento.
 * Il traffico passa dallo stesso proxy dei browser (protezione di rete, vedi net-guard.js):
 * appena i byte ricevuti superano il limite la connessione viene chiusa.
 */
const http = require('http');
const https = require('https');
const tls = require('tls');
const net = require('net');

const tooBig = (size) => Object.assign(new Error('too big'), { reason: 'too_big', size });

// Socket verso host:port attraverso un proxy HTTP (CONNECT)
function tunnel(proxy, host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const target = net.isIPv6(host) ? `[${host}]:${port}` : `${host}:${port}`;
    const auth = proxy.username ? 'Basic ' + Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64') : null;
    const req = http.request({ host: proxy.hostname, port: proxy.port || 80, method: 'CONNECT', path: target,
      headers: { Host: target, ...(auth ? { 'Proxy-Authorization': auth } : {}) }, timeout: timeoutMs });
    req.once('connect', (res, socket) => {
      if (res.statusCode === 200) return resolve(socket);
      socket.destroy();
      return reject(Object.assign(new Error('proxy ' + res.statusCode), { code: res.statusCode === 403 ? 'private_host' : undefined }));
    });
    req.once('timeout', () => req.destroy(new Error('timeout')));
    req.once('error', reject);
    req.end();
  });
}

function bypassed(host, list) {
  return String(list || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
    .some((b) => host === b || (b.startsWith('.') ? host.endsWith(b) : host.endsWith('.' + b)));
}

async function requestOnce(url, { proxyUrl, bypass, headers, timeoutMs }) {
  const proxy = proxyUrl && !bypassed(url.hostname, bypass) ? new URL(proxyUrl.includes('://') ? proxyUrl : 'http://' + proxyUrl) : null;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  const opts = { method: 'GET', host, port, path: url.pathname + url.search, headers: { Host: url.host, ...headers }, timeout: timeoutMs };
  if (proxy) {
    // La richiesta usa SOLO il socket del tunnel autorizzato dal proxy: nessun agente
    // (con "agent: false" Node creerebbe un agente che apre una propria connessione diretta).
    const socket = await tunnel(proxy, host, port, timeoutMs);
    const conn = url.protocol === 'https:' ? tls.connect({ socket, servername: net.isIP(host) ? undefined : host }) : socket;
    opts.createConnection = () => conn;
    opts.agent = undefined;
    opts.viaTunnel = conn;
  }
  const mod = url.protocol === 'https:' ? https : http;
  const tunnelSocket = opts.viaTunnel;
  delete opts.viaTunnel;
  return new Promise((resolve, reject) => {
    const req = mod.request(opts, (res) => {
      // verifica: la risposta arriva dal socket del tunnel
      if (tunnelSocket && res.socket !== tunnelSocket) { res.destroy(); reject(new Error('socket not bound to proxy tunnel')); return; }
      resolve(res);
    });
    req.once('timeout', () => req.destroy(new Error('timeout')));
    req.once('error', reject);
    req.end();
  });
}

/**
 * GET con limite di byte. opts: { maxBytes, timeoutMs, maxRedirects, headers, headersFor, proxyUrl, bypass, assertUrl }
 * assertUrl viene chiamato per l'indirizzo iniziale e per ogni redirect; headersFor(url) restituisce le
 * intestazioni da aggiungere per quell'indirizzo (es. i cookie autorizzati per QUEL dominio e percorso).
 * Restituisce { status, headers, body (Buffer), url }.
 */
async function fetchLimited(rawUrl, { maxBytes, timeoutMs = 25000, maxRedirects = 5, headers = {}, headersFor = null, proxyUrl = '', bypass = '', assertUrl = async () => {} } = {}) {
  let url = new URL(rawUrl);
  const deadline = Date.now() + timeoutMs;
  for (let hop = 0; ; hop++) {
    await assertUrl(url.href);
    const hopHeaders = { ...headers, ...(headersFor ? await headersFor(url.href) : {}) };
    const res = await requestOnce(url, { proxyUrl, bypass, headers: hopHeaders, timeoutMs: Math.max(1000, deadline - Date.now()) });
    if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
      res.resume();
      if (hop >= maxRedirects) throw Object.assign(new Error('too many redirects'), { reason: 'error' });
      url = new URL(res.headers.location, url);
      if (!/^https?:$/.test(url.protocol)) throw Object.assign(new Error('bad redirect'), { reason: 'error' });
      continue;
    }
    const len = Number(res.headers['content-length'] || 0);
    if (len > maxBytes) { res.destroy(); throw tooBig(len); }
    const chunks = [];
    let size = 0;
    const body = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => res.destroy(new Error('timeout')), Math.max(1000, deadline - Date.now()));
      res.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) { clearTimeout(timer); reject(tooBig(size)); res.destroy(); return; }
        chunks.push(c);
      });
      res.once('end', () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
      res.once('error', (e) => { clearTimeout(timer); reject(e); });
      res.once('aborted', () => { clearTimeout(timer); reject(new Error('aborted')); });
    });
    return { status: res.statusCode, headers: res.headers, body, url: url.href };
  }
}

module.exports = { fetchLimited };
