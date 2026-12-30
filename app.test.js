import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn } from 'node:child_process';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-')); process.env.DATA_DIR = dir; process.env.WHATSAPP_OFF = '1';
const { isProgressReport, useReader, dayView } = await import('../src/reports.js');
const { check } = await import('../src/claude.js');
const { db } = await import('../src/store.js');
const { matchGroups, handle } = await import('../src/whatsapp.js');
const { writeDay } = await import('../src/sheet.js');
const { dayOf } = await import('../src/config.js');
const MSG = '*Progress Report of the Day*\nDuct fixing 1,040 m first floor\nWorkers: 6\nTomorrow second floor';
const good = { status: 'working', workers: 6, work: [{ task_id: 1, task: 'Duct fixing', location: 'First floor', quantity: 1040, unit: 'm' }], problems: [], tomorrow: ['Second floor'] };

test('title: accepted and ignored', () => {
  for (const t of ['Progress Report of the Day', '*PROGRESS REPORT OF THE DAY*\nx', 'Adani Raipur HVAC\n\n📋 Progress report of the day:', 'Progess Report of the day', 'Daily progress report', 'Progress report for today']) assert.ok(isProgressReport(t), t);
  for (const t of ['', 'Good morning', 'Please send progress report', 'Send the progress report by 6', 'a\nb\nc\nd\nProgress Report of the Day']) assert.ok(!isProgressReport(t), t);
});
test('numbers not in the message are flagged', () => {
  const o = { message: MSG, sentDay: '2026-12-29', tasks: [{ id: 1 }] };
  assert.deepEqual(check(good, o).flags, []);
  const r = check({ status: 'nonsense', workers: 9, work: [{ task: 'Duct', quantity: 50, task_id: 7 }, { task: 'Paint' }, null] }, o);
  assert.equal(r.status, 'working'); assert.equal(r.work[0].taskId, null); assert.equal(r.flags.length, 3);
  assert.equal(check({ ...good, date_in_message: '2026-12-28' }, o).day, '2026-12-28');
  assert.equal(check({ ...good, date_in_message: '2027-12-28' }, o).day, '2026-12-29');
});
const now = Date.now(), today = dayOf(now);
const m = (jid, id, text, extra = {}) => ({ key: { remoteJid: jid, id }, pushName: 'Ravi', messageTimestamp: now / 1000 - 5, message: { conversation: text }, ...extra });
test('only the two groups and only titled messages are kept', async () => {
  useReader(async () => '```json\n' + JSON.stringify(good) + '\n```');
  matchGroups([{ id: 'a@g.us', subject: 'ADANI  Raipur HVAC ' }, { id: 'b@g.us', subject: 'AVPL Yadadri' }, { id: 'c@g.us', subject: 'Family' }]);
  assert.deepEqual(db.sites.map(s => s.jid), ['a@g.us', 'b@g.us']);
  await handle(m('c@g.us', '1', MSG)); await handle(m('91@s.whatsapp.net', '2', MSG)); await handle(m('a@g.us', '3', 'Good morning')); await handle(m('a@g.us', '4', MSG, { messageTimestamp: now / 1000 - 5 * 86400 }));
  assert.equal(db.reports.length, 0);
  await handle(m('a@g.us', '5', MSG)); await handle(m('a@g.us', '5', MSG));
  await handle({ ...m('b@g.us', '6', ''), message: { ephemeralMessage: { message: { imageMessage: { caption: MSG } } } } });
  assert.equal(db.reports.length, 2);
});
test('rupees, edits and deletes', async () => {
  db.tasks.push({ id: 1, site: 'Adani Raipur HVAC', name: 'Duct fixing', unit: 'm', rate: 10 }); db.sites[0].dailyWage = 700;
  const id = db.reports[0].id; db.reports[0].work[0].taskId = 1;
  let r = dayView(today)[0].reports[0];
  assert.deepEqual([r.value, r.wages, r.difference], [10400, 4200, 6200]);
  db.reports[0].state = 'confirmed';
  await handle({ ...m('a@g.us', '7', ''), message: { protocolMessage: { type: 14, key: { id: '5' }, editedMessage: { conversation: MSG.replace('1,040', '900') } } } });
  assert.equal(db.reports.length, 2); assert.equal(db.reports.find(x => x.id === id).state, 'to_check');
  await handle({ ...m('b@g.us', '8', ''), message: { protocolMessage: { type: 0, key: { id: '6' } } } });
  assert.equal(dayView(today)[1].reports.length, 0);
});
test('a Claude failure keeps the message', async () => {
  useReader(async () => { throw Object.assign(new Error('x'), { status: 401 }); });
  const r = await handle(m('b@g.us', '9', MSG));
  assert.match(r.error, /key is wrong/); assert.equal(r.message, MSG);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'reports.json'))).reports.length, 3);
});
test('sheet rows are updated, not repeated', async () => {
  const tabs = {};
  const api = async (p, method, body) => {
    if (p.startsWith('?')) return { sheets: Object.keys(tabs).map(title => ({ properties: { title } })) };
    if (p === ':batchUpdate') { body.requests.forEach(r => { tabs[r.addSheet.properties.title] = []; }); return {}; }
    if (method === 'POST') { assert.equal(body.valueInputOption, 'RAW'); body.data.forEach(d => { const [, t, n] = d.range.match(/'(.+)'!A(\d+)/); tabs[t][n - 1] = d.values[0]; }); return {}; }
    return { values: tabs[decodeURIComponent(p).match(/'(.+)'/)[1]].map(r => [r[0]]) };
  };
  await writeDay(today, { closed: true }, api); await writeDay(today, { closed: true }, api);
  assert.equal(tabs['Daily progress'].length, 3); assert.equal(tabs['Work items'].length, 2);
  await writeDay('2026-01-01', { closed: true }, api); assert.equal(tabs['Daily progress'].length, 5); assert.equal(tabs['Daily progress'][3][3], 'No report');
});
let srv; after(() => srv?.kill());
test('server: password needed, test message without a key says so', async () => {
  srv = spawn(process.execPath, ['src/index.js'], { env: { PATH: process.env.PATH, PORT: 4123, DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'pd-')), WHATSAPP_OFF: '1', APP_PASSWORD: 'correct-horse-1' } });
  await new Promise(r => srv.stdout.on('data', d => String(d).includes('Running') && r()));
  const go = (u, o = {}) => fetch('http://127.0.0.1:4123' + u, { ...o, headers: { 'Content-Type': 'application/json', ...o.headers } });
  assert.equal((await go('/healthz')).status, 200);
  for (const u of ['/api/setup', '/api/day']) assert.equal((await go(u)).status, 401);
  assert.equal((await go('/api/setup', { headers: { cookie: 's=9999999999999.' + 'a'.repeat(64) } })).status, 401);
  assert.equal((await go('/login', { method: 'POST', body: '{"password":"no"}' })).status, 401);
  const cookie = (await go('/login', { method: 'POST', body: '{"password":"correct-horse-1"}' })).headers.get('set-cookie').split(';')[0];
  const send = message => go('/api/test', { method: 'POST', headers: { cookie }, body: JSON.stringify({ site: 'AVPL Yadadri', message }) });
  assert.equal((await send('hello')).status, 400); assert.equal((await send(MSG)).status, 200);
  const d = await (await go('/api/day', { headers: { cookie } })).json();
  assert.match(d.sites[1].reports[0].error, /key is not set/);
  assert.equal((await go('/api/report', { method: 'PUT', headers: { cookie }, body: JSON.stringify({ id: d.sites[1].reports[0].id, state: 'confirmed' }) })).status, 400);
});
