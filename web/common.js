// SPDX-License-Identifier: Apache-2.0
// What both pages share: escaping, the modules' widgets mounted with a read-only host, and time in words.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let catalogue = null;
export async function modules() {
  catalogue ??= fetch('/api/modules').then((r) => r.json()).then((list) => Object.fromEntries(list.map((m) => [m.driver, m])));
  return catalogue;
}

export function ago(t) {
  if (!t) return 'no reading yet';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 90) return `${Math.max(0, s)} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

// A module's widget on a read-only host: readings from `feed`, settings as the device's owner keeps them
export async function mount(el, driver, { latest, settings, feed }) {
  const m = (await modules())[driver];
  if (!m?.widget) { el.textContent = `${driver}: no widget`; return () => {}; }
  const [{ default: widget }, enrich] = await Promise.all([
    import(m.widget), m.enrich ? import(m.enrich).then((x) => x.default) : null,
  ]);
  const subs = new Set();
  let last = latest ? { reading: { [driver]: latest.raw }, enriched: latest.enriched } : null;
  feed((x) => { last = x; subs.forEach((cb) => cb(x)); });
  return widget(el, {
    readonly: true, lang: 'en', enrich, settings: settings ?? {},
    subscribe(cb) { subs.add(cb); if (last) cb(last); return () => subs.delete(cb); },
    save: () => Promise.reject(new Error('settings are changed by the device owner')),
  });
}
