// SPDX-License-Identifier: Apache-2.0
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
let app, base, clock = 1_800_000_000_000;

before(async () => {
  app = createApp({ moduleDirs: [path.join(here, 'fixtures', 'modules')], adminToken: 'admin', now: () => clock });
  await new Promise((ok) => app.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${app.address().port}`;
});
after(() => { app.closeAllConnections(); app.close(); });

const call = async (method, p, body, key) => {
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: body == null ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: r.status, body: r.headers.get('content-type')?.startsWith('application/json') ? await r.json() : await r.text() };
};

test('modules: those with a [host]; an enricher with imports is refused', async () => {
  const r = await call('GET', '/api/modules');
  assert.deepEqual(r.body.map((m) => m.driver).sort(), ['demo', 'slow']);
  assert.equal(r.body.find((m) => m.driver === 'demo').widget, '/modules/demo/widget.js');
  assert.equal((await call('GET', '/modules/demo/widget.js')).status, 200);
  assert.equal((await call('GET', '/modules/bad/enrich.js')).status, 404);
});

test('a device: made, sends, enriched with its settings, listed, read back', async () => {
  const made = await call('POST', '/api/devices', { name: 'Desk <b>counter</b>', board: 'Pico W', modules: ['demo'] });
  assert.equal(made.status, 201);
  const { id, key } = made.body;
  let r = await call('POST', `/api/devices/${id}/readings`, { demo: { count: 3 } }, key);
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.demo.enriched, { value: 3 });
  assert.equal((await call('PUT', `/api/devices/${id}/settings/demo`, { factor: 10 }, key)).status, 200);
  clock += 2000;
  r = await call('POST', `/api/devices/${id}/readings`, { demo: { count: 4 } }, key);
  assert.deepEqual(r.body.demo.enriched, { value: 40 });
  const list = await call('GET', '/api/devices');
  const d = list.body.find((x) => x.id === id);
  assert.equal(d.name, 'Desk <b>counter</b>');            // kept as text; the pages escape it
  assert.deepEqual(d.latest.demo.enriched, { value: 40 });
  const one = await call('GET', `/api/devices/${id}`);
  assert.deepEqual(one.body.settings, { demo: { factor: 10 } });
  const rows = await call('GET', `/api/devices/${id}/readings?from=${clock - 60_000}&to=${clock}`);
  assert.equal(rows.body.length, 2);
  const steps = await call('GET', `/api/devices/${id}/readings?from=${clock - 60_000}&to=${clock}&step=60000`);
  assert.equal(steps.body.length, 1);
  assert.equal(steps.body[0].enriched.value, 21.5);
  assert.equal(steps.body[0].raw.count, 3.5);
});

test('keys: wrong key, other device, unknown module, too big, not JSON', async () => {
  const a = (await call('POST', '/api/devices', { name: 'a', modules: ['demo'] })).body;
  const b = (await call('POST', '/api/devices', { name: 'b', modules: ['demo'] })).body;
  assert.equal((await call('POST', `/api/devices/${a.id}/readings`, { demo: { count: 1 } }, b.key)).status, 401);
  assert.equal((await call('POST', `/api/devices/${a.id}/readings`, { demo: { count: 1 } })).status, 401);
  assert.equal((await call('POST', `/api/devices/${a.id}/readings`, { slow: {} }, a.key)).status, 400);
  assert.equal((await call('POST', `/api/devices/${a.id}/readings`, { demo: { s: 'x'.repeat(5000) } }, a.key)).status, 413);
  assert.equal((await call('POST', `/api/devices/${a.id}/readings`, '{nope', a.key)).status, 400);
  assert.equal((await call('PUT', `/api/devices/${a.id}/settings/demo`, { factor: 2 }, b.key)).status, 401);
  assert.equal((await call('DELETE', `/api/devices/${a.id}`, null, b.key)).status, 401);
  assert.equal((await call('DELETE', `/api/devices/${b.id}`, null, b.key)).status, 200);
  assert.equal((await call('GET', `/api/devices/${b.id}`)).status, 404);
});

test('new devices: modules must be known, a name, three a day from one address', async () => {
  assert.equal((await call('POST', '/api/devices', { name: 'x', modules: ['nope'] })).status, 400);
  assert.equal((await call('POST', '/api/devices', { name: '', modules: ['demo'] })).status, 400);
  assert.equal((await call('POST', '/api/devices', { name: 'x', modules: [] })).status, 400);
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await call('POST', '/api/devices', { name: `n${i}`, modules: ['demo'] })).status);
  assert.equal(codes.at(-1), 429);                        // three kept today from this address, then no more
  assert.ok(codes.filter((c) => c === 201).length <= 3);
  clock += 86_400_000 + 1;
});

test('rate: a burst of ten, then one a second', async () => {
  const { id, key } = (await call('POST', '/api/devices', { name: 'fast', modules: ['demo'] })).body;
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await call('POST', `/api/devices/${id}/readings`, { demo: { count: i } }, key)).status);
  assert.deepEqual(codes, [...Array(10).fill(201), 429, 429]);
  clock += 1000;
  assert.equal((await call('POST', `/api/devices/${id}/readings`, { demo: { count: 1 } }, key)).status, 201);
});

test('an enricher that does not stop is stopped, and the reading kept', async () => {
  const { id, key } = (await call('POST', '/api/devices', { name: 'slow', modules: ['slow'] })).body;
  const r = await call('POST', `/api/devices/${id}/readings`, { slow: { n: 1 } }, key);
  assert.equal(r.status, 201);
  assert.match(r.body.slow.enriched.error, /timed out/);
});

test('quiet a week: the key expires and the device leaves the list; a showcase stays', async () => {
  clock += 86_400_000 + 1;
  const q = (await call('POST', '/api/devices', { name: 'quiet', modules: ['demo'] })).body;
  const s = (await call('POST', '/api/devices', { name: 'showcase', modules: ['demo'] })).body;
  assert.equal((await call('POST', `/api/admin/devices/${s.id}`, { showcase: true }, 'wrong')).status, 401);
  assert.equal((await call('POST', `/api/admin/devices/${s.id}`, { showcase: true }, 'admin')).status, 200);
  clock += 8 * 86_400_000;
  assert.equal((await call('POST', `/api/devices/${q.id}/readings`, { demo: { count: 1 } }, q.key)).status, 410);
  assert.equal((await call('POST', `/api/devices/${s.id}/readings`, { demo: { count: 1 } }, s.key)).status, 201);
  const ids = (await call('GET', '/api/devices')).body.map((d) => d.id);
  assert.ok(ids.includes(s.id) && !ids.includes(q.id));
  assert.equal(ids[0], s.id);
});

test('live: a reading reaches a listener', async () => {
  const { id, key } = (await call('POST', '/api/devices', { name: 'live', modules: ['demo'] })).body;
  const ctl = new AbortController();
  const r = await fetch(`${base}/api/devices/${id}/live`, { signal: ctl.signal });
  const reader = r.body.getReader();
  await reader.read();                                        // ": live"
  await call('POST', `/api/devices/${id}/readings`, { demo: { count: 7 } }, key);
  let got = '';
  while (!got.includes('data:')) got += new TextDecoder().decode((await reader.read()).value);
  assert.deepEqual(JSON.parse(got.split('data: ')[1]).readings.demo.enriched, { value: 7 });
  ctl.abort();
});

test('live: one stream carries every device', async () => {
  const { id, key } = (await call('POST', '/api/devices', { name: 'all', modules: ['demo'] })).body;
  const ctl = new AbortController();
  const reader = (await fetch(`${base}/api/live`, { signal: ctl.signal })).body.getReader();
  await reader.read();
  await call('POST', `/api/devices/${id}/readings`, { demo: { count: 9 } }, key);
  let got = '';
  while (!got.includes('data:')) got += new TextDecoder().decode((await reader.read()).value);
  const msg = JSON.parse(got.split('data: ')[1]);
  assert.equal(msg.device, id);
  assert.deepEqual(msg.readings.demo.enriched, { value: 9 });
  ctl.abort();
});

test('pages and files: served with a content security policy, no path escapes', async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal((await fetch(`${base}/d/abc`)).status, 200);
  assert.equal((await fetch(`${base}/web/..%2Fpackage.json`)).status, 404);
  assert.equal((await fetch(`${base}/web/style.css`)).status, 200);
});
