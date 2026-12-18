// SPDX-License-Identifier: Apache-2.0
// Devices, their readings and settings, in SQLite (node:sqlite). Readings older than the retention are pruned, but not
// those of showcase devices. Keys are kept only as their SHA-256.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export function openStore(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, key_hash TEXT NOT NULL, name TEXT NOT NULL, about TEXT NOT NULL DEFAULT '',
      board TEXT NOT NULL DEFAULT '', modules TEXT NOT NULL, showcase INTEGER NOT NULL DEFAULT 0,
      hidden INTEGER NOT NULL DEFAULT 0, reports INTEGER NOT NULL DEFAULT 0,
      created INTEGER NOT NULL, last INTEGER, ip_hash TEXT NOT NULL DEFAULT '');
    CREATE TABLE IF NOT EXISTS readings (
      device TEXT NOT NULL, t INTEGER NOT NULL, module TEXT NOT NULL, raw TEXT NOT NULL, enriched TEXT);
    CREATE INDEX IF NOT EXISTS readings_device_t ON readings (device, t);
    CREATE TABLE IF NOT EXISTS settings (
      device TEXT NOT NULL, module TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (device, module));
  `);
  const row = (d) => d && { ...d, modules: JSON.parse(d.modules), showcase: !!d.showcase, hidden: !!d.hidden };
  const q = {
    insert: db.prepare(`INSERT INTO devices (id, key_hash, name, about, board, modules, created, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
    get: db.prepare(`SELECT * FROM devices WHERE id = ?`),
    all: db.prepare(`SELECT * FROM devices ORDER BY showcase DESC, last DESC`),
    byIp: db.prepare(`SELECT COUNT(*) AS n FROM devices WHERE ip_hash = ? AND created > ?`),
    touch: db.prepare(`UPDATE devices SET last = ? WHERE id = ?`),
    del: db.prepare(`DELETE FROM devices WHERE id = ?`),
    delReadings: db.prepare(`DELETE FROM readings WHERE device = ?`),
    delSettings: db.prepare(`DELETE FROM settings WHERE device = ?`),
    flags: db.prepare(`UPDATE devices SET showcase = COALESCE(?, showcase), hidden = COALESCE(?, hidden) WHERE id = ?`),
    report: db.prepare(`UPDATE devices SET reports = reports + 1 WHERE id = ?`),
    add: db.prepare(`INSERT INTO readings (device, t, module, raw, enriched) VALUES (?, ?, ?, ?, ?)`),
    latest: db.prepare(`SELECT r.module, r.t, r.raw, r.enriched FROM readings r
      JOIN (SELECT module, MAX(t) AS t FROM readings WHERE device = ? GROUP BY module) m ON r.module = m.module AND r.t = m.t
      WHERE r.device = ?`),
    range: db.prepare(`SELECT t, module, raw, enriched FROM readings WHERE device = ? AND t >= ? AND t <= ? ORDER BY t LIMIT 20000`),
    getSet: db.prepare(`SELECT module, json FROM settings WHERE device = ?`),
    putSet: db.prepare(`INSERT INTO settings (device, module, json) VALUES (?, ?, ?) ON CONFLICT (device, module) DO UPDATE SET json = excluded.json`),
    prune: db.prepare(`DELETE FROM readings WHERE t < ? AND device NOT IN (SELECT id FROM devices WHERE showcase = 1)`),
  };
  const parse = (s) => (s == null ? null : JSON.parse(s));
  return {
    db,
    createDevice: ({ id, key, name, about, board, modules, ip, created = Date.now() }) =>
      q.insert.run(id, sha256(key), name, about ?? '', board ?? '', JSON.stringify(modules), created, ip ? sha256(ip) : ''),
    device: (id) => row(q.get.get(id)),
    devices: () => q.all.all().map(row),
    createdByIp: (ip, since) => q.byIp.get(sha256(ip), since).n,
    keyOk: (d, key) => !!d && !!key && sha256(key) === d.key_hash,
    touch: (id, t) => q.touch.run(t, id),
    deleteDevice: (id) => { q.delReadings.run(id); q.delSettings.run(id); q.del.run(id); },
    setFlags: (id, { showcase, hidden }) => q.flags.run(showcase == null ? null : +!!showcase, hidden == null ? null : +!!hidden, id),
    report: (id) => q.report.run(id),
    addReading: (id, t, module, raw, enriched) => q.add.run(id, t, module, JSON.stringify(raw), enriched == null ? null : JSON.stringify(enriched)),
    latest: (id) => Object.fromEntries(q.latest.all(id, id).map((r) => [r.module, { t: r.t, raw: parse(r.raw), enriched: parse(r.enriched) }])),
    range: (id, from, to) => q.range.all(id, from, to).map((r) => ({ t: r.t, module: r.module, raw: parse(r.raw), enriched: parse(r.enriched) })),
    settings: (id) => Object.fromEntries(q.getSet.all(id).map((r) => [r.module, JSON.parse(r.json)])),
    putSettings: (id, module, s) => q.putSet.run(id, module, JSON.stringify(s)),
    prune: (before) => q.prune.run(before).changes,
    close: () => db.close(),
  };
}
