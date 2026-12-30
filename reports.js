import { config, dayOf, norm } from './config.js';
import { db, save, activeSites } from './store.js';
import { readReport } from './claude.js';

// "Progress Report of the Day", also with bold marks, emoji or small spelling slips.
const TITLE = /\b(daily\s+)?prog\w*\s+report(\s+(of|for))?(\s+the)?(\s+(day|today))?\b/;
export function isProgressReport(message) {
  const top = String(message || '').split('\n').map(norm).filter(Boolean).slice(0, 3);
  return top.some(l => { const m = l.match(TITLE); return !!m && (m[1] || m[6]); });
}

let ask, changed = () => {};
export const useReader = fn => { ask = fn; };          // tests only
export const onChange = fn => { changed = fn; };

let queue = Promise.resolve();
const inTurn = fn => (queue = queue.then(fn, fn));

/** Save the message first, then read it: a Claude failure never loses a report. */
export function receive({ id, site, message, sender, sentAt }) {
  if (!isProgressReport(message)) return Promise.resolve(null);
  return inTurn(async () => {
    let r = db.reports.find(x => x.id === id);
    if (r && r.message === message) return r;
    if (r) Object.assign(r, { message, state: 'to_check', edited: true });
    else { r = { id, site, message, sender: sender || '', sentAt, state: 'to_check', day: dayOf(sentAt) }; db.reports.push(r); }
    save();
    return read(r);
  });
}
async function read(r) {
  const before = r.day;
  try {
    const out = await readReport({ message: r.message, site: r.site, sentDay: dayOf(r.sentAt), tasks: db.tasks.filter(t => t.site === r.site) }, ask);
    if (r.edited) out.flags.push('The sender edited this message');
    Object.assign(r, out, { error: null });
  } catch (e) {
    const msg = e?.status === 401 ? 'Claude key is wrong or was deleted' : e?.status === 400 && /credit/i.test(e.message) ? 'Claude account has no credit' : e?.status ? `Claude is not available (${e.status})` : e.message;
    Object.assign(r, { error: msg, work: r.work || [], problems: r.problems || [], tomorrow: r.tomorrow || [], flags: [], status: r.status || 'working', workers: r.workers ?? null });
  }
  save(); changed(before); if (r.day !== before) changed(r.day);
  return r;
}
export const readAgain = id => inTurn(() => { const r = db.reports.find(x => x.id === id); if (!r) throw new Error('Report not found'); r.state = 'to_check'; return read(r); });
export function withdraw(id) {
  const r = db.reports.find(x => x.id === id);
  if (r && r.state !== 'withdrawn') { r.state = 'withdrawn'; save(); changed(r.day); }
}

const round = n => Math.round(n * 100) / 100;
export function withMoney(r) {
  const site = db.sites.find(s => s.name === r.site);
  const work = (r.work || []).map(w => {
    const t = db.tasks.find(x => x.id === w.taskId && x.site === r.site);
    return { ...w, rate: t?.rate ?? null, value: t?.rate > 0 && w.quantity !== null ? round(w.quantity * t.rate) : null };
  });
  const wages = r.workers !== null && r.workers !== undefined && site?.dailyWage > 0 ? round(r.workers * site.dailyWage) : null;
  const complete = work.length > 0 && work.every(w => w.value !== null);
  const value = work.some(w => w.value !== null) ? round(work.reduce((a, w) => a + (w.value || 0), 0)) : null;
  return { ...r, work, wages, value, difference: r.status === 'working' && complete && wages !== null ? round(value - wages) : null };
}

export function dayView(day) {
  return activeSites().map(s => {
    const reports = db.reports.filter(r => r.site === s.name && r.day === day && r.state !== 'withdrawn').sort((a, b) => a.sentAt - b.sentAt).map(withMoney);
    const live = reports.filter(r => r.state !== 'rejected');
    if (live.length > 1) live.forEach(r => { r.flags = [...r.flags, 'More than one report for this site and day']; });
    return { site: s.name, dailyWage: s.dailyWage, reports };
  });
}
