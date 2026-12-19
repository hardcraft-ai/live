// SPDX-License-Identifier: Apache-2.0
// Readings over MQTT. A device publishes to live/<id>/readings the same JSON object it would POST, with its key in it:
//   { "key": "<the device's key>", "si1151": { "lux": 312.4, ... } }
// The broker lets anyone publish there but no one but this service read, so a key is seen only here. This service reads
// the topic with the broker's own client (mosquitto_sub), so it needs no MQTT library of its own.
import { spawn } from 'node:child_process';

const TOPIC = /^live\/([a-z0-9]{1,16})\/readings$/;

// One line of `mosquitto_sub -F '%t %x'`: the topic, a space, the payload in hex
export function parseLine(line) {
  const at = line.indexOf(' ');
  if (at < 0) return null;
  const m = line.slice(0, at).match(TOPIC), hex = line.slice(at + 1).trim();
  if (!m || hex.length % 2 || !/^[0-9a-f]*$/i.test(hex)) return null;
  let body;
  try { body = JSON.parse(Buffer.from(hex, 'hex').toString('utf8')); } catch { return { id: m[1], error: 'not JSON' }; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { id: m[1], error: 'not a JSON object' };
  const { key, ...readings } = body;
  return { id: m[1], key: typeof key === 'string' ? key : '', readings };
}

// Reads the broker until stopped, starting the client again when it ends. ingest(id, key, readings) throws when refused.
export function mqttIn({ host = '127.0.0.1', port = 1884, ingest, bin = 'mosquitto_sub', args, log = console.log, retry = 5000 }) {
  let child = null, stopped = false, partial = '', timer = null;
  const refused = new Map();      // device -> the last time a refusal was logged (one line a minute at most)
  function handle(line) {
    const msg = parseLine(line);
    if (!msg) return;
    try {
      if (msg.error) throw new Error(msg.error);
      ingest(msg.id, msg.key, msg.readings);
    } catch (err) {
      const t = Date.now();
      if ((refused.get(msg.id) ?? 0) < t - 60_000) { refused.set(msg.id, t); log(`mqtt: ${msg.id}: ${err.message}`); }
    }
  }
  function start() {
    if (stopped) return;
    child = spawn(bin, args ?? ['-h', host, '-p', String(port), '-i', `live-${process.pid}`, '-q', '0', '-t', 'live/+/readings', '-F', '%t %x'],
      { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      partial += chunk;
      let at;
      while ((at = partial.indexOf('\n')) >= 0) { handle(partial.slice(0, at)); partial = partial.slice(at + 1); }
      if (partial.length > 20_000) partial = '';
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (t) => log(`mqtt: ${t.trim()}`));
    child.on('error', (err) => log(`mqtt: ${err.message}`));
    child.on('close', () => { child = null; partial = ''; if (!stopped) timer = setTimeout(start, retry); });
  }
  start();
  return { stop() { stopped = true; clearTimeout(timer); child?.kill(); } };
}
