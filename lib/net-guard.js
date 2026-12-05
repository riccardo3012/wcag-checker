'use strict';

/*
 * Protezione di rete (SSRF) per i browser delle scansioni.
 *
 * Tutto il traffico dei browser passa da questo piccolo proxy locale. Per ogni connessione
 * (pagina, redirect, immagini, script, fetch, WebSocket…) il proxy risolve il nome, controlla
 * che TUTTI gli indirizzi siano pubblici e si collega all'indirizzo appena verificato: così
 * un nome che punta a una rete interna, o che cambia indirizzo dopo il controllo
 * (DNS rebinding), non viene mai raggiunto.
 *
 * Se è configurato un proxy aziendale (SCAN_PROXY / HTTPS_PROXY) il traffico verificato
 * prosegue attraverso di esso.
 */
const http = require('http');
const net = require('net');
const dns = require('dns').promises;

// Reti non pubbliche (RFC 1918, loopback, link-local, CGNAT, riservate, multicast, IPv6 locali…)
const blocked = new net.BlockList();
for (const [addr, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(addr, prefix, 'ipv4');
for (const [addr, prefix] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
  ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2001:db8::', 32], ['100::', 64],
]) blocked.addSubnet(addr, prefix, 'ipv6');

function isPrivateIp(ip) {
  ip = String(ip).replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (net.isIPv4(ip)) return blocked.check(ip, 'ipv4');
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    // IPv4 incapsulato in IPv6 (::ffff:a.b.c.d, ::a.b.c.d, ::ffff:7f00:1)
    const v4 = /^(?:0*:)*(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(l.replace(/^::/, '0:'));
    if (v4) return isPrivateIp(v4[1]);
    const hex = /^(?:0*:)*ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(l.replace(/^::/, '0:'));
    if (hex) {
      const a = parseInt(hex[1], 16), b = parseInt(hex[2], 16);
      return isPrivateIp(`${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`);
    }
    return blocked.check(ip, 'ipv6');
  }
  return true; // non è un indirizzo valido: trattalo come non sicuro
}

const LOCAL_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home\.arpa)$/i;

// Risolve il nome e restituisce un indirizzo pubblico verificato, oppure null.
// Con un proxy a monte e DNS non disponibile qui, la risoluzione la fa il proxy: restituisce 'upstream'.
async function resolvePublic(host, { upstream }) {
  host = String(host).replace(/^\[|\]$/g, '');
  if (!host || LOCAL_NAMES.test(host)) return null;
  if (net.isIP(host)) return isPrivateIp(host) ? null : host;
  let addrs;
  try {
    addrs = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    return upstream ? 'upstream' : null;
  }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) return null;
  return addrs[0].address;
}

function parseHostPort(s, defPort) {
  const m = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(String(s));
  return m ? { host: m[1], port: Number(m[2] || defPort) } : null;
}

/**
 * Avvia il proxy di controllo su 127.0.0.1 (porta casuale).
 * upstreamUrl: proxy aziendale opzionale (http://host:porta).
 * Restituisce { url, close(), blockedHosts }.
 */
function startGuard({ upstreamUrl = '' } = {}) {
  const upstream = upstreamUrl ? new URL(upstreamUrl.includes('://') ? upstreamUrl : 'http://' + upstreamUrl) : null;
  const upAuth = upstream && upstream.username ? 'Basic ' + Buffer.from(`${decodeURIComponent(upstream.username)}:${decodeURIComponent(upstream.password)}`).toString('base64') : null;
  const recentBlocks = [];
  const noteBlock = (host) => { recentBlocks.push({ host, at: Date.now() }); if (recentBlocks.length > 50) recentBlocks.shift(); };

  // Apre un socket verso host:port (direttamente all'IP verificato, o tramite il proxy a monte).
  function openTunnel(ip, host, port) {
    return new Promise((resolve, reject) => {
      if (!upstream) {
        const s = net.connect({ host: ip, port }, () => resolve(s));
        s.once('error', reject);
        return;
      }
      // Al proxy a monte si passa il nome (i proxy aziendali filtrano per nome di dominio);
      // il nome è già stato verificato qui sopra. Restano possibili cambi di DNS tra il nostro
      // controllo e la risoluzione fatta dal proxy: la rete del proxy deve comunque essere protetta.
      const dest = host;
      const target = net.isIPv6(dest) ? `[${dest}]:${port}` : `${dest}:${port}`;
      const req = http.request({
        host: upstream.hostname, port: upstream.port || 80, method: 'CONNECT', path: target,
        headers: { Host: target, ...(upAuth ? { 'Proxy-Authorization': upAuth } : {}) },
      });
      req.once('connect', (res, socket) => (res.statusCode === 200 ? resolve(socket) : (socket.destroy(), reject(new Error('upstream ' + res.statusCode)))));
      req.once('error', reject);
      req.end();
    });
  }

  const server = http.createServer(async (req, res) => {
    // Richieste http:// in chiaro (URL assoluto)
    let u;
    try { u = new URL(req.url); } catch { res.writeHead(400).end(); return; }
    if (u.protocol !== 'http:') { res.writeHead(400).end(); return; }
    const port = Number(u.port || 80);
    const ip = await resolvePublic(u.hostname, { upstream: !!upstream });
    if (!ip) { noteBlock(u.hostname); res.writeHead(403, { 'Content-Type': 'text/plain' }).end('Blocked by WCAG Checker network guard'); return; }
    let socket;
    try { socket = await openTunnel(ip, u.hostname, port); } catch { res.writeHead(502).end(); return; }
    const headers = { ...req.headers };
    delete headers['proxy-connection']; delete headers['proxy-authorization'];
    headers.host = u.host;
    const out = http.request({ createConnection: () => socket, method: req.method, path: u.pathname + u.search, headers });
    out.on('response', (r) => { res.writeHead(r.statusCode, r.rawHeaders); r.pipe(res); });
    out.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(out);
  });

  // HTTPS e WebSocket: tunnel CONNECT
  server.on('connect', async (req, client, head) => {
    client.on('error', () => {});
    const hp = parseHostPort(req.url, 443);
    const ip = hp && await resolvePublic(hp.host, { upstream: !!upstream });
    if (!ip) { noteBlock(hp ? hp.host : req.url); client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    let socket;
    try { socket = await openTunnel(ip, hp.host, hp.port); } catch { client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); return; }
    socket.on('error', () => client.destroy());
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head && head.length) socket.write(head);
    socket.pipe(client);
    client.pipe(socket);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(() => r())),
        // ultimo host bloccato dopo un certo istante (per messaggi d'errore chiari)
        blockedSince: (t) => recentBlocks.filter((b) => b.at >= t).map((b) => b.host),
      });
    });
  });
}

module.exports = { startGuard, isPrivateIp, resolvePublic };
