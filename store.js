// One small JSON file on the Render disk. Written to a temp file first, so a
// restart in the middle of a save cannot damage it.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const file = path.join(config.dataDir, 'reports.json');
fs.mkdirSync(config.dataDir, { recursive: true });
const empty = { sites: [], reports: [], tasks: [], nextTask: 1 };
export const db = fs.existsSync(file) ? { ...empty, ...JSON.parse(fs.readFileSync(file, 'utf8')) } : empty;
for (const name of config.groups) if (!db.sites.some(s => s.name === name)) db.sites.push({ name, jid: null, dailyWage: null });
export const activeSites = () => db.sites.filter(s => config.groups.includes(s.name));
export function save() {
  fs.writeFileSync(file + '.tmp', JSON.stringify(db, null, 1), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}
save();
