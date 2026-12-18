// SPDX-License-Identifier: Apache-2.0
// Starts the service. Settings from the environment:
//   LIVE_PORT (8790), LIVE_HOST (127.0.0.1), LIVE_DB (data/live.db), LIVE_MODULES (folders of ModuleCraft modules, ':'-separated),
//   LIVE_ADMIN_TOKEN (for /api/admin), LIVE_TRUST_PROXY=1 (behind a proxy that sets X-Real-IP),
//   LIVE_MQTT=host:port (a broker to read live/<id>/readings from, with mosquitto_sub; none when unset)
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './app.mjs';
import { mqttIn } from './mqtt.mjs';

const db = process.env.LIVE_DB ?? 'data/live.db';
fs.mkdirSync(path.dirname(db), { recursive: true });
const app = createApp({
  db,
  moduleDirs: (process.env.LIVE_MODULES ?? '').split(':').filter(Boolean),
  adminToken: process.env.LIVE_ADMIN_TOKEN || null,
  trustProxy: process.env.LIVE_TRUST_PROXY === '1',
});
const port = Number(process.env.LIVE_PORT ?? 8790), host = process.env.LIVE_HOST ?? '127.0.0.1';
app.listen(port, host, () => console.log(`live on http://${host}:${port}, ${app.reloadModules()} modules`));
process.on('SIGHUP', () => console.log(`modules reloaded: ${app.reloadModules()}`));
if (process.env.LIVE_MQTT) {
  const [host, port = '1883'] = process.env.LIVE_MQTT.split(':');
  mqttIn({ host, port: Number(port), ingest: app.ingest });
  console.log(`readings also from MQTT ${host}:${port}`);
}
