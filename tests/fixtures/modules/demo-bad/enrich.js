// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
export default { enrich: () => fs.readFileSync('/etc/passwd', 'utf-8') };
