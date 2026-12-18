// SPDX-License-Identifier: Apache-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.mjs';
import { parseLine, mqttIn } from '../server/mqtt.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const hex = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('hex');

test('a line of mosquitto_sub: topic and hex payload', () => {
  assert.deepEqual(parseLine(`live/abc123/readings ${hex({ key: 'k', demo: { count: 1 } })}`), { id: 'abc123', key: 'k', readings: { demo: { count: 1 } } });
  assert.equal(parseLine(`live/abc/other ${hex({})}`), null);
  assert.equal(parseLine(`live/ABC/readings ${hex({})}`), null);
  assert.equal(parseLine('live/abc/readings zz'), null);
  assert.deepEqual(parseLine(`live/abc/readings ${hex('[1]')}`), { id: 'abc', error: 'not a JSON object' });
  assert.deepEqual(parseLine(`live/abc/readings ${hex('{')}`), { id: 'abc', error: 'not JSON' });
});

test('readings over MQTT: with the key they are kept, without it refused and logged', async () => {
  const app = createApp({ moduleDirs: [path.join(here, 'fixtures', 'modules')] });
  await new Promise((ok) => app.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${app.address().port}`;
  const made = await (await fetch(base + '/api/devices', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'MQTT counter', modules: ['demo'] }) })).json();
  // a stand-in for mosquitto_sub: prints what the broker would hand on
  const lines = [
    `live/${made.id}/readings ${hex({ key: made.key, demo: { count: 7 } })}`,
    `live/${made.id}/readings ${hex({ key: 'wrong', demo: { count: 8 } })}`,
  ];
  const logged = [];
  let done;
  const ended = new Promise((ok) => (done = ok));
  const sub = mqttIn({ bin: process.execPath, args: ['-e', `console.log(${JSON.stringify(lines.join('\n'))})`], ingest: app.ingest,
    log: (t) => { logged.push(t); }, retry: 60_000 });
  const t0 = Date.now();
  while (!app.store.latest(made.id).demo && Date.now() - t0 < 5000) await new Promise((ok) => setTimeout(ok, 50));
  await new Promise((ok) => setTimeout(ok, 200));
  sub.stop(); done();
  await ended;
  assert.deepEqual(app.store.latest(made.id).demo.enriched, { value: 7 });
  assert.ok(logged.some((t) => t.includes(made.id) && t.includes('wrong key')), logged.join('\n'));
  app.closeAllConnections(); app.close();
});

test('the API answers other origins (the IDE), the admin API does not', async () => {
  const app = createApp({ moduleDirs: [path.join(here, 'fixtures', 'modules')], adminToken: 'a' });
  await new Promise((ok) => app.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${app.address().port}`;
  const pre = await fetch(base + '/api/devices/abc/readings', { method: 'OPTIONS', headers: { Origin: 'https://ide.example', 'Access-Control-Request-Method': 'POST' } });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), '*');
  assert.match(pre.headers.get('access-control-allow-headers'), /Authorization/);
  const made = await fetch(base + '/api/devices', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://ide.example' },
    body: JSON.stringify({ name: 'IDE', modules: ['demo'] }) });
  assert.equal(made.headers.get('access-control-allow-origin'), '*');
  const adm = await fetch(base + '/api/admin/devices/abc', { method: 'POST', headers: { Origin: 'https://ide.example' } });
  assert.equal(adm.headers.get('access-control-allow-origin'), null);
  app.closeAllConnections(); app.close();
});
