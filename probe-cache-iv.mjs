import { createStore } from 'file:///E:/dsh-plugin/lib/store.js';
import { homedir } from 'node:os';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const dirs = [join(homedir(), '.dsh', 'stock-desk'), join(homedir(), '.dsh', 'profiles', 'prof1', 'stock-desk')];
for (const d of dirs) {
  const f = join(d, 'cache.json');
  if (!existsSync(f)) { console.log('无', f); continue; }
  const j = JSON.parse(readFileSync(f, 'utf8'));
  const keys = Object.keys(j.entries ?? j);
  const ivKeys = keys.filter((k) => /^v4:/.test(k));
  console.log(f, 'entries', keys.length, 'iv', ivKeys.length);
  for (const k of ivKeys.slice(0, 8)) {
    const e = (j.entries ?? j)[k];
    const v = e?.value ?? e;
    const ann = v?.announcements;
    console.log('  ', k, 'ann:', ann ? `n=${ann.n} riskCount=${ann.riskCount} risks=${(ann.risks ?? []).map((r) => r.risk).join('/') || '-'}` : 'none');
  }
}
