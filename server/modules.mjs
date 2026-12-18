// SPDX-License-Identifier: Apache-2.0
// The modules whose readings the service takes: ModuleCraft module folders (a checkout's modules/, or packages fetched
// from its registry), each with module.toml's [driver] and [host]. Enrichers run here in a vm context with a time
// limit; widgets are served to the browser as they are. Only these run: nothing a visitor sends.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const LIMIT_MS = 50;

// Only what is needed from module.toml: quoted strings of the top level, of [driver] and of [host]
export function readToml(text) {
  const out = { '': {} };
  let section = '';
  for (const line of text.split('\n')) {
    const s = line.match(/^\[([\w.-]+)\]/);
    if (s) { section = s[1]; out[section] ??= {}; continue; }
    const kv = line.match(/^([\w-]+)\s*=\s*"([^"]*)"/);
    if (kv) (out[section] ??= {})[kv[1]] = kv[2];
  }
  return out;
}

function wrap(source, file) {
  if ((source.match(/export default/g) ?? []).length !== 1 || /^\s*import\s/m.test(source)) {
    throw new Error(`${file}: an ES module with one export default and no imports`);
  }
  return `(() => {\n${source.replace('export default', 'return')}\n})()`;
}

function sandbox(source, file) {
  const ctx = vm.createContext({});
  vm.runInContext(`globalThis.__m = ${wrap(source, file)};`, ctx, { timeout: LIMIT_MS, filename: file });
  return (reading, settings) => {
    ctx.__in = JSON.stringify([reading, settings ?? {}]);
    const out = vm.runInContext('(() => { const [r, s] = JSON.parse(__in); return JSON.stringify(__m.enrich(r, s) ?? null); })()', ctx, { timeout: LIMIT_MS });
    return JSON.parse(out);
  };
}

export function loadModules(dirs) {
  const byDriver = new Map();
  for (const dir of dirs) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const home = path.join(dir, e.name);
      let toml;
      try { toml = readToml(fs.readFileSync(path.join(home, 'module.toml'), 'utf-8')); } catch { continue; }
      const driver = toml.driver?.name, host = toml.host ?? {};
      if (!driver || !host.command) continue;
      const m = { id: toml['']?.id ?? e.name, name: toml['']?.name ?? e.name, what: toml['']?.what ?? '', version: toml['']?.version ?? '',
        driver, command: host.command, files: {} };
      try {
        for (const k of ['enrich', 'widget']) {
          if (!host[k]) continue;
          const f = path.join(home, path.basename(host[k]));
          m.files[k] = fs.readFileSync(f, 'utf-8');
          wrap(m.files[k], f);                                   // refuse it now, not when a reading comes
        }
        m.enrich = m.files.enrich ? sandbox(m.files.enrich, `${m.id}/${host.enrich}`) : null;
      } catch (err) { console.error(`module ${m.id}: ${err.message}`); continue; }
      byDriver.set(driver, m);
    }
  }
  return byDriver;
}
