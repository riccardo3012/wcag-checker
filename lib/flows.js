'use strict';

// Registrazione e riproduzione di user flow con checkpoint di scansione.
const db = require('./db');
const { newContext, gotoSafe, userError, normalizeInputUrl } = require('./browser');
const { analyzePage } = require('./analyze');

const MAX_SESSIONS = Number(process.env.MAX_RECORDER_SESSIONS || 3);
const IDLE_MS = 10 * 60 * 1000;
const KEYS = ['Tab', 'Shift+Tab', 'Enter', 'Escape', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Backspace', 'PageDown', 'PageUp'];

const flows = db.collection('flows', { columns: (f) => ({ ts: f.updatedAt }), summarize: (f) => ({ id: f.id, name: f.name, project: f.project, release: f.release, startUrl: f.startUrl, steps: f.steps.length, checkpoints: f.steps.filter((s) => s.type === 'checkpoint').length, updatedAt: f.updatedAt, lastRun: f.lastRun || null }) });
const runs = db.collection('runs', { columns: (r) => ({ ts: r.runAt, parent: r.flowId, status: r.status }), summarize: (r) => ({ id: r.id, flowId: r.flowId, flowName: r.flowName, project: r.project, release: r.release, runAt: r.runAt, status: r.status, totals: r.totals }) });

// --- Sessioni di registrazione --------------------------------------------------
const sessions = new Map();
setInterval(() => {
  for (const [id, s] of sessions) if (Date.now() - s.lastUsed > IDLE_MS) closeSession(id);
}, 60 * 1000).unref();

async function settle(page) {
  await page.waitForLoadState('load', { timeout: 10000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(250);
  // Nuovo documento dopo una navigazione: riattiva il tracciamento dei cambiamenti
  await page.evaluate(() => window.__a11y && !window.__a11y.armed && window.__a11y.arm()).catch(() => {});
}

async function snapshot(s) {
  const shot = await s.page.screenshot({ type: 'jpeg', quality: 60, scale: 'css' }).catch(() => null);
  const vp = s.page.viewportSize();
  return {
    id: s.id, url: s.page.url(), title: await s.page.title().catch(() => ''),
    viewport: vp, shot: shot ? shot.toString('base64') : null,
    steps: s.steps, checkpoints: s.checkpoints.map(cpSummary),
  };
}

async function startSession({ url, env = {} }) {
  if (sessions.size >= MAX_SESSIONS) throw userError('too_many_sessions');
  const context = await newContext(env);
  const page = await context.newPage();
  try {
    await gotoSafe(page, url);
  } catch (e) {
    await context.close().catch(() => {});
    throw e;
  }
  const s = { id: db.newId('rec'), context, page, env, startUrl: page.url(), steps: [{ type: 'goto', url: page.url() }], checkpoints: [], lastUsed: Date.now() };
  sessions.set(s.id, s);
  await settle(page);
  return snapshot(s);
}

function getSession(id) {
  const s = sessions.get(id);
  if (!s) throw userError('session_expired');
  s.lastUsed = Date.now();
  return s;
}

async function sessionAction(id, a) {
  const s = getSession(id);
  const p = s.page;
  const vp = p.viewportSize();
  const inView = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x <= vp.width && y <= vp.height;
  switch (a.type) {
    case 'click': {
      if (typeof a.selector === 'string' && a.selector.trim()) {
        const sel = a.selector.trim().slice(0, 500);
        try { await p.locator(sel).first().click({ timeout: 5000 }); } catch { throw userError('selector_not_found', sel); }
        const label = await p.locator(sel).first().evaluate((el) => (el.getAttribute('aria-label') || el.innerText || el.value || el.localName || '').trim().slice(0, 60)).catch(() => '');
        s.steps.push({ type: 'click', selector: sel, label });
        break;
      }
      if (!inView(a.x, a.y)) throw userError('bad_action');
      const info = await p.evaluate(([x, y]) => window.__a11y.elementAt(x, y), [a.x, a.y]).catch(() => null);
      await p.mouse.click(a.x, a.y);
      s.steps.push({ type: 'click', selector: info ? info.css : null, x: a.x, y: a.y, label: info ? (info.name || info.text || info.tag) : '' });
      break;
    }
    case 'type': {
      const text = String(a.text || '').slice(0, 500);
      const target = await p.evaluate(() => {
        const el = document.activeElement;
        return el && el !== document.body ? { css: window.__a11y.cssPath(el), type: el.getAttribute('type') || el.localName } : null;
      });
      if (!target) throw userError('no_focus');
      await p.locator(target.css).fill(text).catch(async () => { await p.keyboard.type(text); });
      s.steps.push({ type: 'fill', selector: target.css, value: text, secret: target.type === 'password' });
      break;
    }
    case 'press': {
      if (!KEYS.includes(a.key)) throw userError('bad_action');
      await p.keyboard.press(a.key === 'Space' ? ' ' : a.key);
      s.steps.push({ type: 'press', key: a.key });
      break;
    }
    case 'scroll': {
      const dy = Math.max(-5000, Math.min(5000, Number(a.dy) || 0));
      await p.mouse.wheel(0, dy);
      s.steps.push({ type: 'scroll', dy });
      break;
    }
    case 'goto': {
      await gotoSafe(p, a.url);
      s.steps.push({ type: 'goto', url: p.url() });
      break;
    }
    case 'wait': {
      const ms = Math.max(100, Math.min(10000, Number(a.ms) || 1000));
      await p.waitForTimeout(ms);
      s.steps.push({ type: 'wait', ms });
      break;
    }
    case 'checkpoint': {
      const name = String(a.name || `Checkpoint ${s.checkpoints.length + 1}`).slice(0, 120);
      const report = await analyzePage(p, { dynamic: true });
      s.checkpoints.push({ name, stepIndex: s.steps.length, report });
      s.steps.push({ type: 'checkpoint', name });
      break;
    }
    case 'undo': {
      // Rimuove l'ultimo step registrato (non annulla l'azione nel browser)
      const last = s.steps.length > 1 ? s.steps.pop() : null;
      if (last && last.type === 'checkpoint') s.checkpoints.pop();
      break;
    }
    default:
      throw userError('bad_action');
  }
  if (a.type !== 'checkpoint' && a.type !== 'undo') await settle(p);
  return snapshot(s);
}

function sessionCheckpoint(id, index) {
  const s = getSession(id);
  return s.checkpoints[index] || null;
}

async function closeSession(id) {
  const s = sessions.get(id);
  if (!s) return null;
  sessions.delete(id);
  await s.context.close().catch(() => {});
  return { steps: s.steps, startUrl: s.startUrl, env: s.env, checkpoints: s.checkpoints };
}

// --- Flussi salvati e riproduzione -----------------------------------------------
function sanitizeSteps(steps) {
  if (!Array.isArray(steps)) return [];
  return steps.slice(0, 200).map((st) => {
    const o = { type: String(st.type) };
    if (st.selector) o.selector = String(st.selector).slice(0, 500);
    if (st.label) o.label = String(st.label).slice(0, 120);
    if (st.url) o.url = String(st.url).slice(0, 2048);
    if (st.value !== undefined) o.value = String(st.value).slice(0, 500);
    if (st.secret) o.secret = true;
    if (st.key) o.key = String(st.key);
    if (st.name) o.name = String(st.name).slice(0, 120);
    if (Number.isFinite(st.dy)) o.dy = st.dy;
    if (Number.isFinite(st.ms)) o.ms = st.ms;
    if (Number.isFinite(st.x)) o.x = st.x;
    if (Number.isFinite(st.y)) o.y = st.y;
    return o;
  }).filter((st) => ['goto', 'click', 'fill', 'press', 'scroll', 'wait', 'checkpoint'].includes(st.type));
}

async function saveFlow(input, id) {
  const prev = id ? await flows.get(id) : null;
  if (id && !prev) return null;
  const steps = sanitizeSteps(input.steps || (prev && prev.steps));
  if (!steps.length || steps[0].type !== 'goto') throw userError('flow_needs_start');
  const now = new Date().toISOString();
  const flow = {
    ...(prev || { id: db.newId('flow'), createdAt: now }),
    name: String(input.name || (prev && prev.name) || 'User flow').slice(0, 120),
    project: String(input.project ?? (prev && prev.project) ?? '').slice(0, 120),
    release: String(input.release ?? (prev && prev.release) ?? '').slice(0, 120),
    env: input.env || (prev && prev.env) || {},
    startUrl: steps[0].url,
    steps,
    updatedAt: now,
  };
  return flows.put(flow);
}

async function runFlow(flowId, { onProgress } = {}) {
  const flow = await flows.get(flowId);
  if (!flow) throw userError('not_found');
  const context = await newContext(flow.env || {});
  const page = await context.newPage();
  const stepResults = [];
  const checkpoints = [];
  let status = 'passed';
  try {
    for (const [i, st] of flow.steps.entries()) {
      const r = { index: i, type: st.type, ok: true };
      try {
        if (st.type === 'goto') await gotoSafe(page, normalizeInputUrl(st.url));
        else if (st.type === 'click') {
          if (st.selector) await page.locator(st.selector).first().click({ timeout: 10000 });
          else await page.mouse.click(st.x, st.y);
        } else if (st.type === 'fill') await page.locator(st.selector).first().fill(st.value || '', { timeout: 10000 });
        else if (st.type === 'press') await page.keyboard.press(st.key === 'Space' ? ' ' : st.key);
        else if (st.type === 'scroll') await page.mouse.wheel(0, st.dy || 0);
        else if (st.type === 'wait') await page.waitForTimeout(st.ms || 1000);
        else if (st.type === 'checkpoint') {
          const report = await analyzePage(page, { dynamic: true });
          checkpoints.push({ name: st.name, stepIndex: i, report });
        }
        if (st.type !== 'checkpoint') await settle(page);
      } catch (err) {
        r.ok = false;
        r.error = err.code || 'step_failed';
        r.detail = (err.detail || err.message || '').split('\n')[0].slice(0, 300);
        status = 'error';
        stepResults.push(r);
        break;
      }
      stepResults.push(r);
      if (onProgress) onProgress(i + 1, flow.steps.length);
    }
  } finally {
    await context.close().catch(() => {});
  }
  const totals = { checkpoints: checkpoints.length, rules: 0, elements: 0, critical: 0 };
  for (const cp of checkpoints) for (const v of cp.report.violations) {
    totals.rules++;
    totals.elements += v.nodes.length;
    if (v.impact === 'critical') totals.critical += v.nodes.length;
  }
  if (status === 'passed' && totals.rules) status = 'issues';
  const run = await runs.put({
    id: db.newId('run'), flowId, flowName: flow.name, project: flow.project, release: flow.release,
    runAt: new Date().toISOString(), status, totals, steps: stepResults, checkpoints,
  });
  // rilegge il flusso: potrebbe essere stato modificato durante l'esecuzione
  const current = await flows.get(flowId);
  if (current) await flows.put({ ...current, lastRun: { id: run.id, runAt: run.runAt, status, totals } });
  return run;
}

const cpSummary = (cp) => ({
  name: cp.name, stepIndex: cp.stepIndex,
  rules: cp.report.violations.length,
  elements: cp.report.violations.reduce((s, v) => s + v.nodes.length, 0),
  dynamic: cp.report.violations.filter((v) => v.custom).map((v) => v.id),
});

async function closeAllSessions() { for (const id of [...sessions.keys()]) await closeSession(id); }

module.exports = {
  KEYS, flows, runs, startSession, sessionAction, sessionCheckpoint, closeSession, closeAllSessions, saveFlow, runFlow,
};
