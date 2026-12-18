// SPDX-License-Identifier: Apache-2.0
// The HTTP service: the device API, the read API, live updates (server-sent events), the pages and the modules' files.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openStore } from './store.mjs';
import { loadModules } from './modules.mjs';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const DAY = 86_400_000;

export const DEFAULTS = {
  quietDays: 7,              // a key with no reading for this long expires, and the device leaves the list
  keepDays: 30,              // readings older than this are pruned (not those of showcase devices)
  devicesPerIpDay: 3,
  maxDevices: 500,           // active devices at once
  perSecond: 1, burst: 10,   // readings of one device
  maxBody: 4096,             // bytes of a reading's body
  maxSettings: 50_000,
  trustProxy: false,         // take the client's address from X-Real-IP (behind the edge's nginx)
};

const ID = 'abcdefghjkmnpqrstuvwxyz23456789';
const newId = () => Array.from(randomBytes(8), (b) => ID[b % ID.length]).join('');
const newKey = () => randomBytes(16).toString('base64url');
const text = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);

class Fail extends Error { constructor(status, message) { super(message); this.status = status; } }

export { Fail };
export function createApp(options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const store = cfg.store ?? openStore(cfg.db ?? ':memory:');
  let modules = loadModules(cfg.moduleDirs ?? []);
  const buckets = new Map();                 // device -> { tokens, t }
  const listeners = new Map();               // device -> Set<res>; '*' -> every device's readings
  const now = cfg.now ?? (() => Date.now());

  const active = (d) => d.showcase || (d.last ?? d.created) > now() - cfg.quietDays * DAY;
  const listed = (d) => !d.hidden && active(d);

  function take(id) {
    const b = buckets.get(id) ?? { tokens: cfg.burst, t: now() };
    b.tokens = Math.min(cfg.burst, b.tokens + ((now() - b.t) / 1000) * cfg.perSecond);
    b.t = now();
    buckets.set(id, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  function publicDevice(d, withLatest = true) {
    const out = { id: d.id, name: d.name, about: d.about, board: d.board, modules: d.modules, showcase: d.showcase,
      created: d.created, last: d.last, active: active(d) };
    if (withLatest) out.latest = store.latest(d.id);
    return out;
  }

  function moduleInfo(m) {
    return { driver: m.driver, id: m.id, name: m.name, what: m.what, version: m.version, command: m.command,
      widget: m.files.widget ? `/modules/${m.driver}/widget.js` : null, enrich: m.files.enrich ? `/modules/${m.driver}/enrich.js` : null,
      page: `https://modulecraft.hardcraft.ai/modules/${m.id}/` };
  }

  const bearer = (req) => (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  function owned(req, id, key = bearer(req)) {
    const d = store.device(id);
    if (!d) throw new Fail(404, 'no such device');
    if (!store.keyOk(d, key)) throw new Fail(401, 'wrong key');
    if (!active(d)) throw new Fail(410, 'the key has expired: the device was quiet too long');
    return d;
  }

  function notify(id, msg) {
    for (const res of listeners.get(id) ?? []) res.write(`data: ${JSON.stringify(msg)}\n\n`);
    if (!store.device(id)?.hidden) for (const res of listeners.get('*') ?? []) res.write(`data: ${JSON.stringify({ device: id, ...msg })}\n\n`);
  }

  function stream(req, res, key) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no', 'Access-Control-Allow-Origin': '*' });
    res.write(': live\n\n');
    const set = listeners.get(key) ?? new Set();
    set.add(res); listeners.set(key, set);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => { clearInterval(ping); set.delete(res); if (!set.size) listeners.delete(key); });
  }

  function addReadings(d, body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Fail(400, 'a JSON object of driver: reading');
    const t = now(), settings = store.settings(d.id), out = {};
    for (const [driver, raw] of Object.entries(body)) {
      if (!d.modules.includes(driver)) throw new Fail(400, `${driver}: not a module of this device`);
    }
    for (const [driver, raw] of Object.entries(body)) {
      const m = modules.get(driver);
      let enriched = null;
      try { enriched = m?.enrich ? m.enrich({ [driver]: raw }, settings[driver]) : null; }
      catch (err) { enriched = { error: String(err.message).slice(0, 200) }; }
      store.addReading(d.id, t, driver, raw, enriched);
      out[driver] = { t, raw, enriched };
    }
    store.touch(d.id, t);
    notify(d.id, { readings: out });
    return out;
  }

  // A device's readings, from HTTP or from MQTT: the key, then the rate, then the readings
  function ingest(id, key, b) {
    const d = owned(null, id, key);
    if (!take(id)) throw new Fail(429, `at most ${cfg.perSecond} reading a second`);
    return addReadings(d, b);
  }

  // Readings of a time range, in steps: numbers of `enriched` (and of `raw`) averaged per step and module
  function series(id, from, to, step) {
    const rows = store.range(id, from, to);
    if (!step) return rows;
    const buckets = new Map();
    for (const r of rows) {
      const k = `${r.module}\u0000${Math.floor(r.t / step) * step}`;
      const b = buckets.get(k) ?? { t: Math.floor(r.t / step) * step, module: r.module, n: 0, sum: { raw: {}, enriched: {} } };
      b.n++;
      for (const part of ['raw', 'enriched']) {
        const o = part === 'raw' ? (r.raw?.[r.module] ?? r.raw) : r.enriched;
        for (const [k2, v] of Object.entries(o ?? {})) if (typeof v === 'number') b.sum[part][k2] = (b.sum[part][k2] ?? 0) + v;
      }
      buckets.set(k, b);
    }
    return [...buckets.values()].map((b) => ({ t: b.t, module: b.module, n: b.n,
      raw: Object.fromEntries(Object.entries(b.sum.raw).map(([k, v]) => [k, v / b.n])),
      enriched: Object.fromEntries(Object.entries(b.sum.enriched).map(([k, v]) => [k, v / b.n])) }));
  }

  async function body(req, limit) {
    let n = 0;
    const parts = [];
    for await (const c of req) { n += c.length; if (n > limit) throw new Fail(413, `at most ${limit} bytes`); parts.push(c); }
    if (!n) return null;
    try { return JSON.parse(Buffer.concat(parts).toString('utf-8')); } catch { throw new Fail(400, 'not JSON'); }
  }

  const clientIp = (req) => (cfg.trustProxy && req.headers['x-real-ip']) || req.socket.remoteAddress || '';

  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8' };
  const SECURITY = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" };

  function send(res, status, data, type = 'application/json; charset=utf-8', extra = {}) {
    const b = typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data);
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-cache', ...SECURITY, ...extra });
    res.end(b);
  }

  function file(res, f) {
    const real = path.resolve(WEB, f);
    if (!real.startsWith(WEB + path.sep) || !fs.existsSync(real)) return send(res, 404, { error: 'not found' });
    send(res, 200, fs.readFileSync(real), TYPES[path.extname(real)] ?? 'application/octet-stream');
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://x'), p = url.pathname, m = req.method;
    let x;
    const read = {};
    if (p.startsWith('/api/') && !p.startsWith('/api/admin/')) {
      // any page may use the API (keys are bearer tokens, never cookies): the craftcore IDE sends a device's readings from the browser
      res.setHeader('Access-Control-Allow-Origin', '*');
      if (m === 'OPTIONS') return send(res, 204, '', 'text/plain', { 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '86400' });
    }
    if (m === 'GET' && p === '/') return file(res, 'index.html');
    if (m === 'GET' && /^\/d\/[a-z0-9]{1,16}$/.test(p)) return file(res, 'device.html');
    if (m === 'GET' && (x = p.match(/^\/web\/([\w.-]+)$/))) return file(res, x[1]);
    if (m === 'GET' && (x = p.match(/^\/modules\/(\w+)\/(widget|enrich)\.js$/))) {
      const mod = modules.get(x[1]);
      if (!mod?.files[x[2]]) throw new Fail(404, 'no such module file');
      return send(res, 200, mod.files[x[2]], TYPES['.js']);
    }
    if (m === 'GET' && p === '/api/modules') return send(res, 200, [...modules.values()].map(moduleInfo), undefined, read);
    if (m === 'GET' && p === '/api/live') return stream(req, res, '*');
    if (m === 'GET' && p === '/api/devices') return send(res, 200, store.devices().filter(listed).map((d) => publicDevice(d)), undefined, read);
    if (m === 'POST' && p === '/api/devices') {
      const b = (await body(req, cfg.maxBody)) ?? {};
      const ip = clientIp(req);
      if (store.createdByIp(ip, now() - DAY) >= cfg.devicesPerIpDay) throw new Fail(429, `at most ${cfg.devicesPerIpDay} new devices a day`);
      if (store.devices().filter(active).length >= cfg.maxDevices) throw new Fail(503, 'the sandbox is full: try again later');
      const mods = Array.isArray(b.modules) ? [...new Set(b.modules.map(String))] : [];
      if (!mods.length || mods.length > 16) throw new Fail(400, 'modules: 1 to 16 drivers, e.g. ["si1151"]');
      const unknown = mods.filter((d) => !modules.has(d));
      if (unknown.length) throw new Fail(400, `not modules the sandbox shows: ${unknown.join(', ')} (see /api/modules)`);
      const name = text(b.name, 60);
      if (!name) throw new Fail(400, 'name: 1 to 60 characters');
      const id = newId(), key = newKey();
      store.createDevice({ id, key, name, about: text(b.about, 60), board: text(b.board, 40), modules: mods, ip, created: now() });
      return send(res, 201, { id, key, page: `/d/${id}`, expires: `after ${cfg.quietDays} days without a reading` });
    }
    if ((x = p.match(/^\/api\/devices\/([a-z0-9]{1,16})(\/.*)?$/))) {
      const [, id, rest = ''] = x;
      if (m === 'GET' && rest === '') {
        const d = store.device(id);
        if (!d || d.hidden) throw new Fail(404, 'no such device');
        return send(res, 200, { ...publicDevice(d), settings: store.settings(id) }, undefined, read);
      }
      if (m === 'DELETE' && rest === '') { owned(req, id); store.deleteDevice(id); return send(res, 200, { deleted: id }); }
      if (m === 'POST' && rest === '/readings') return send(res, 201, ingest(id, bearer(req), await body(req, cfg.maxBody)));
      if (m === 'GET' && rest === '/readings') {
        const d = store.device(id);
        if (!d || d.hidden) throw new Fail(404, 'no such device');
        const to = Number(url.searchParams.get('to') ?? now()), from = Number(url.searchParams.get('from') ?? to - DAY);
        const step = Number(url.searchParams.get('step') ?? 0);
        if (!(to >= from) || to - from > 400 * DAY || (step && step < 1000)) throw new Fail(400, 'from, to (ms), step (ms, at least 1000)');
        return send(res, 200, series(id, from, to, step), undefined, read);
      }
      if (m === 'PUT' && (x = rest.match(/^\/settings\/(\w+)$/))) {
        const d = owned(req, id);
        if (!d.modules.includes(x[1])) throw new Fail(400, `${x[1]}: not a module of this device`);
        const s = await body(req, cfg.maxSettings);
        if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Fail(400, 'settings: a JSON object');
        store.putSettings(id, x[1], s);
        notify(id, { settings: { [x[1]]: s } });
        return send(res, 200, { module: x[1], settings: s });
      }
      if (m === 'POST' && rest === '/report') { if (store.device(id)) store.report(id); return send(res, 202, { reported: id }); }
      if (m === 'GET' && rest === '/live') {
        const d = store.device(id);
        if (!d || d.hidden) throw new Fail(404, 'no such device');
        return stream(req, res, id);
      }
    }
    if (m === 'POST' && (x = p.match(/^\/api\/admin\/devices\/([a-z0-9]{1,16})$/))) {
      if (!cfg.adminToken || req.headers.authorization !== `Bearer ${cfg.adminToken}`) throw new Fail(401, 'admin only');
      if (!store.device(x[1])) throw new Fail(404, 'no such device');
      store.setFlags(x[1], (await body(req, 1000)) ?? {});
      return send(res, 200, publicDevice(store.device(x[1]), false));
    }
    if (m === 'GET' && p === '/healthz') return send(res, 200, { ok: true, modules: modules.size, devices: store.devices().filter(listed).length });
    throw new Fail(404, 'not found');
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((err) => {
      if (!(err instanceof Fail)) console.error(err);
      if (!res.headersSent) send(res, err.status ?? 500, { error: err instanceof Fail ? err.message : 'internal error' });
      else res.end();
    });
  });
  const pruner = setInterval(() => store.prune(now() - cfg.keepDays * DAY), 3600_000);
  pruner.unref();
  server.on('close', () => clearInterval(pruner));
  server.store = store;
  server.ingest = (id, key, b) => ingest(id, key, b);
  server.reloadModules = () => { modules = loadModules(cfg.moduleDirs ?? []); return modules.size; };
  return server;
}
