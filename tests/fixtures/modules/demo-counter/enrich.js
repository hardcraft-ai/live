// SPDX-License-Identifier: Apache-2.0
export default { enrich: (r, s) => (r.demo ? { value: r.demo.count * (s.factor ?? 1) } : null) };
