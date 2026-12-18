// SPDX-License-Identifier: Apache-2.0
import { esc, ago, mount, modules } from '/web/common.js';

const root = document.getElementById('devices');
const devices = await fetch('/api/devices').then((r) => r.json());
const catalogue = await modules();
root.innerHTML = devices.length ? '' : '<p class="mute">No devices yet.</p>';
const streams = new Map();                       // device -> { card, feeds, d }: one stream for the whole page
for (const d of devices) {
  const card = document.createElement('article');
  card.className = 'card';
  card.innerHTML = `<h2><a href="/d/${esc(d.id)}">${esc(d.name)}</a></h2>
    <div class="mute"><span class="dot ${d.last && Date.now() - d.last < 120_000 ? 'on' : ''}"></span><span class="ago">${esc(ago(d.last))}</span></div>
    <div>${d.showcase ? '<span class="tag show">home office</span>' : ''}${d.board ? `<span class="tag">${esc(d.board)}</span>` : ''}${d.modules.map((x) => `<span class="tag">${esc(catalogue[x]?.name ?? x)}</span>`).join('')}</div>`;
  root.append(card);
  const feeds = new Map();
  for (const driver of d.modules) {
    const box = document.createElement('div');
    box.style.marginTop = '.6rem';
    card.append(box);
    mount(box, driver, { latest: d.latest?.[driver], settings: null, feed: (cb) => feeds.set(driver, cb) });
  }
  streams.set(d.id, { card, feeds, d });
}
const es = new EventSource('/api/live');
es.onmessage = (e) => {
  const msg = JSON.parse(e.data), x = streams.get(msg.device);
  if (!x) return;
  for (const [driver, r] of Object.entries(msg.readings ?? {})) { x.feeds.get(driver)?.({ reading: { [driver]: r.raw }, enriched: r.enriched }); x.d.last = r.t; }
  x.card.querySelector('.ago').textContent = ago(x.d.last);
  x.card.querySelector('.dot').classList.add('on');
};
setInterval(() => document.querySelectorAll('.card').forEach((c, i) => {
  if (devices[i]) c.querySelector('.ago').textContent = ago(devices[i].last);
}), 10_000);
