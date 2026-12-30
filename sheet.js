// Writes a day to the Google Sheet. Running it again updates the same rows.
import { GoogleAuth } from 'google-auth-library';
import { config, dayOf } from './config.js';
import { dayView } from './reports.js';

export const sheetState = { ok: null, message: config.sheetId && config.googleJson ? 'Not used yet' : 'Not connected' };
const DAILY = 'Daily progress', ITEMS = 'Work items';
const HEAD = {
  [DAILY]: ['Key', 'Date', 'Site', 'Status', 'Work done', 'Workers', 'Wages (Rs, estimate)', 'Work value (Rs)', 'Difference (Rs)', 'Problems', 'Plan for tomorrow', 'To check', 'Office check', 'Sent by', 'Sent at'],
  [ITEMS]: ['Key', 'Date', 'Site', 'Task', 'Location', 'Quantity', 'Unit', 'Rate (Rs)', 'Value (Rs)', 'Office check'],
};
const LABEL = { to_check: 'To check', confirmed: 'Confirmed', rejected: 'Rejected' };
const blank = v => v ?? '';

export function rowsFor(day, { closed = false } = {}) {
  const out = { [DAILY]: [], [ITEMS]: [] };
  for (const s of dayView(day)) {
    if (!s.reports.length && closed) out[DAILY].push([`${day}|${s.site}|none`, day, s.site, 'No report', '', '', '', '', '', '', '', 'No progress report received', '', '', '']);
    for (const r of s.reports) {
      const key = `${day}|${s.site}|${r.id}`;
      const work = r.work.map(w => [w.task, w.location && `(${w.location})`, w.quantity ?? '?', w.unit].filter(x => x !== '' && x != null).join(' ')).join('; ');
      out[DAILY].push([key, day, s.site, r.statusReason && r.status !== 'working' ? `${r.status}: ${r.statusReason}` : r.status, work, blank(r.workers), blank(r.wages), blank(r.value), blank(r.difference),
        r.problems.join('; '), r.tomorrow.join('; '), [r.error, ...r.flags].filter(Boolean).join('; '), LABEL[r.state], r.sender, new Date(r.sentAt).toLocaleString('en-GB', { timeZone: config.tz })]);
      r.work.forEach((w, i) => out[ITEMS].push([`${key}|${i}`, day, s.site, w.task, w.location, blank(w.quantity), w.unit, blank(w.rate), blank(w.value), LABEL[r.state]]));
    }
  }
  return out;
}

let auth;
async function google(path, method = 'GET', data) {
  auth ||= new GoogleAuth({ credentials: JSON.parse(config.googleJson), scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
  const c = await auth.getClient();
  return (await c.request({ url: `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(config.sheetId)}${path}`, method, data })).data;
}
const col = n => String.fromCharCode(64 + n);

export async function writeDay(day, opts = {}, api = google) {
  const rows = rowsFor(day, opts);
  const have = (await api('?fields=sheets.properties.title')).sheets.map(s => s.properties.title);
  const missing = Object.keys(HEAD).filter(t => !have.includes(t));
  if (missing.length) await api(':batchUpdate', 'POST', { requests: missing.map(title => ({ addSheet: { properties: { title } } })) });
  const data = [];
  for (const tab of Object.keys(HEAD)) {
    const width = HEAD[tab].length, last = col(width);
    const keys = ((await api(`/values/${encodeURIComponent(`'${tab}'!A:A`)}`)).values || []).map(r => r[0] || '');
    if (!keys.length) data.push({ range: `'${tab}'!A1:${last}1`, values: [HEAD[tab]] });
    let next = Math.max(keys.length, 1) + 1;
    const now = new Set(rows[tab].map(r => r[0]));
    keys.forEach((k, i) => { if (k.startsWith(day + '|') && !now.has(k)) data.push({ range: `'${tab}'!A${i + 1}:${last}${i + 1}`, values: [Array(width).fill('')] }); });
    for (const r of rows[tab]) { const at = keys.indexOf(r[0]); const n = at >= 0 ? at + 1 : next++; data.push({ range: `'${tab}'!A${n}:${last}${n}`, values: [r] }); }
  }
  // RAW: text from WhatsApp must never run as a formula
  if (data.length) await api('/values:batchUpdate', 'POST', { valueInputOption: 'RAW', data });
}

const waiting = new Set(); let running = false, timer;
const closed = day => day < dayOf() || (day === dayOf() && Number(new Date().toLocaleString('en-GB', { timeZone: config.tz, hour: '2-digit', hourCycle: 'h23' })) >= config.reportHour);
export function queueDay(day) {
  if (!config.sheetId || !config.googleJson) return;
  waiting.add(day); clearTimeout(timer); timer = setTimeout(flush, 1500);
}
export async function flush() {
  if (running) return; running = true;
  while (waiting.size) {
    const [day] = waiting; waiting.delete(day);
    try { await writeDay(day, { closed: closed(day) }); Object.assign(sheetState, { ok: true, message: `Updated ${new Date().toLocaleTimeString('en-GB', { timeZone: config.tz })}` }); }
    catch (e) {
      const s = e?.response?.status || e?.status;
      Object.assign(sheetState, { ok: false, message: s === 403 ? 'No access: share the Sheet with the service account as Editor, and turn on the Google Sheets API' : s === 404 ? 'Sheet not found: check GOOGLE_SHEET_ID' : /JSON/.test(e.message) ? 'GOOGLE_SERVICE_ACCOUNT_JSON is not valid' : `Could not update (${s || e.message})` });
      waiting.add(day); timer = setTimeout(flush, 5 * 60e3); break;
    }
  }
  running = false;
}
