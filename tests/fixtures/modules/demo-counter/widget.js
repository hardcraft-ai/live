// SPDX-License-Identifier: Apache-2.0
export default function widget(el, host) {
  const off = host.subscribe((x) => { el.textContent = String(x.enriched?.value ?? '-'); });
  return () => off();
}
