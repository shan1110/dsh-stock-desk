// 用真实配置跑一遍 normalizeConfig：确认新增的提醒字段不会把已有配置判坏
import { normalizeConfig } from '../lib/store.js';
import fs from 'node:fs';

const path = 'C:/Users/Administrator/.dsh/stock-desk/config.json';
const raw = JSON.parse(fs.readFileSync(path, 'utf8'));
const { config, notes } = normalizeConfig(raw);

console.log('groups:', config.groups.map((g) => `${g.id}:${g.name}:${g.items.length}`).join(' | '));
console.log('positions:', Object.entries(config.positions).map(([c, v]) => `${c}=${v.cost ?? '-'}/${v.shares ?? '-'}${v.held ? '/held' : ''}`).join(' '));
console.log('alerts:', JSON.stringify(config.alerts));
console.log('notes:', notes.length ? notes.join(' / ') : '(none)');
