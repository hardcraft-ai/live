// SPDX-License-Identifier: Apache-2.0
import { esc, ago, mount, modules } from '/web/common.js';

const id = location.pathname.split('/').pop();
const root = document.getElementById('device');
const res = await fetch(`/api/devices/${encodeURIComponent(id)}`);
if (!res.ok) { root.innerHTML = '<p>No such device.</p>'; throw new Error('no device'); }
const d = await res.json();
const catalogue = await modules();
document.title = `${d.name} · Hardcraft live`;
document.getElementById('about').textContent = d.about || '';
root.innerHTML = `<h2 style="margin-top:0">${esc(d.name)}</h2>
  <p class="mute"><span class="dot"></span><span class="ago">${esc(ago(d.last))}</span>
  ${d.showcase ? '<span class="tag show">home office</span>' : ''}${d.board ? `<span class="tag">${esc(d.board)}</span>` : ''}</p>
  <div class="grid" id="mods"></div>`;
const feeds = new Map(), charts = new Map();
for (const driver of d.modules) {
  const m = catalogue[driver];
  const card = document.createElement('article');
  card.className = 'card';
  card.innerHTML = `<h2>${esc(m?.name ?? driver)}</h2><div class="mute">${esc(m?.what ?? '')}</div><div class="w" style="margin:.6rem 0"></div>
    <label class="mute">Last 24 h of <select></select></label><svg class="chart" role="img"></svg>
    <p class="mute" style="margin:.4rem 0 0">Module: <a href="${esc(m?.page ?? '#')}">${esc(m?.id ?? driver)}</a></p>`;
  document.getElementById('mods').append(card);
  mount(card.querySelector('.w'), driver, { latest: d.latest?.[driver], settings: d.settings?.[driver], feed: (cb) => feeds.set(driver, cb) });
  charts.set(driver, card);
}

// 24 hours in five-minute steps: one line of a chosen number of the enricher's result (or of the raw reading)
async function draw() {
  const to = Date.now(), from = to - 86_400_000;
  const rows = await fetch(`/api/devices/${encodeURIComponent(id)}/readings?from=${from}&to=${to}&step=300000`).then((r) => r.json());
  for (const [driver, card] of charts) {
    const mine = rows.filter((r) => r.module === driver);
    const src = (r) => (Object.keys(r.enriched ?? {}).length ? r.enriched : r.raw);
    const keys = [...new Set(mine.flatMap((r) => Object.keys(src(r) ?? {})))];
    const sel = card.querySelector('select');
    if (sel.options.length !== keys.length) { sel.innerHTML = keys.map((k) => `<option>${esc(k)}</option>`).join(''); sel.onchange = draw; }
    const key = sel.value || keys[0], svg = card.querySelector('svg');
    const pts = mine.map((r) => [r.t, src(r)?.[key]]).filter(([, v]) => typeof v === 'number');
    if (pts.length < 2) { svg.innerHTML = '<text x="8" y="20">Not enough readings yet</text>'; continue; }
    const W = 600, H = 180, lo = Math.min(...pts.map((p) => p[1])), hi = Math.max(...pts.map((p) => p[1])), span = hi - lo || 1;
    const x = (t) => ((t - from) / (to - from)) * (W - 50) + 45, y = (v) => H - 20 - ((v - lo) / span) * (H - 35);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('aria-label', `${key} over the last 24 hours, ${lo.toFixed(1)} to ${hi.toFixed(1)}`);
    svg.innerHTML = `<line x1="45" x2="${W - 5}" y1="${y(lo)}" y2="${y(lo)}"/><line x1="45" x2="${W - 5}" y1="${y(hi)}" y2="${y(hi)}"/>
      <text x="2" y="${y(hi) + 4}">${esc(hi.toFixed(1))}</text><text x="2" y="${y(lo) + 4}">${esc(lo.toFixed(1))}</text>
      <text x="45" y="${H - 3}">24 h ago</text><text x="${W - 5}" y="${H - 3}" text-anchor="end">now</text>
      <path d="${pts.map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join('')}"/>`;
  }
}
draw();
setInterval(draw, 60_000);

const es = new EventSource(`/api/devices/${encodeURIComponent(id)}/live`);
es.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  for (const [driver, r] of Object.entries(msg.readings ?? {})) { feeds.get(driver)?.({ reading: { [driver]: r.raw }, enriched: r.enriched }); d.last = r.t; }
  root.querySelector('.ago').textContent = ago(d.last);
  root.querySelector('.dot').classList.add('on');
};
