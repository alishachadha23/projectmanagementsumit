import crypto from 'node:crypto';
import express from 'express';
import { config, dayOf, isDay } from './config.js';
import { db, save, activeSites } from './store.js';
import { dayView, receive, readAgain, onChange } from './reports.js';
import { STATUSES } from './claude.js';
import { queueDay, sheetState } from './sheet.js';
import { wa, connect, pairingCode, relink, stop } from './whatsapp.js';

if (config.password.length < 10) { console.error('Set APP_PASSWORD (10 characters or more).'); process.exit(1); }
onChange(queueDay);

const app = express();
app.set('trust proxy', 1); app.disable('x-powered-by');
app.use((req, res, next) => { res.set({ 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' }); next(); });
app.use(express.json({ limit: '100kb' }));
app.get('/healthz', (req, res) => res.send('ok'));

// ── Login: one shared password for the demo ──
const key = crypto.createHash('sha256').update('progress-demo:' + config.password).digest();
const sign = v => crypto.createHmac('sha256', key).update(v).digest('hex');
const same = (a, b) => { const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest(); return crypto.timingSafeEqual(x, y); };
const loggedIn = req => { const m = /(?:^|; )s=(\d+)\.([0-9a-f]{64})/.exec(req.headers.cookie || ''); return !!m && Number(m[1]) > Date.now() && same(m[2], sign(m[1])); };
const fails = new Map();
app.post('/login', (req, res) => {
  const f = fails.get(req.ip); const recent = f && Date.now() - f.at < 15 * 60e3 ? f.n : 0;
  if (recent >= 10) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes.' });
  if (!same(req.body?.password || '', config.password)) { if (fails.size > 5000) fails.clear(); fails.set(req.ip, { n: recent + 1, at: Date.now() }); return res.status(401).json({ error: 'Wrong password' }); }
  fails.delete(req.ip);
  const until = String(Date.now() + 7 * 864e5);
  res.cookie('s', `${until}.${sign(until)}`, { httpOnly: true, sameSite: 'strict', secure: config.production, maxAge: 7 * 864e5, encode: String }).json({ ok: true });
});
app.use(express.static(new URL('../public', import.meta.url).pathname));
app.use('/api', (req, res, next) => (loggedIn(req) ? next() : res.status(401).json({ error: 'Please log in' })));

const wrap = fn => async (req, res) => { try { res.json((await fn(req)) ?? { ok: true }); } catch (e) { res.status(400).json({ error: e.message }); } };
const amount = (v, what) => { if (v === '' || v == null) return null; const n = Number(v); if (!Number.isFinite(n) || n < 0) throw new Error(`${what} must be a number`); return n; };
const siteOf = name => { const s = activeSites().find(x => x.name === name); if (!s) throw new Error('Site not found'); return s; };
const refresh = site => new Set(db.reports.filter(r => r.site === site).map(r => r.day)).forEach(queueDay);

app.get('/api/day', wrap(req => {
  const day = req.query.day || dayOf(); if (!isDay(day)) throw new Error('Date is not valid');
  return { day, today: dayOf(), sites: dayView(day), tasks: db.tasks };
}));
app.get('/api/setup', wrap(() => ({ whatsapp: wa, groups: activeSites().map(s => ({ name: s.name, found: !!s.jid })), claude: !!config.claudeKey, model: config.model, sheet: sheetState })));
app.post('/api/pair', wrap(async req => ({ code: await pairingCode(req.body.number) })));
app.post('/api/relink', wrap(relink));
app.post('/api/test', wrap(async req => {
  siteOf(req.body.site);
  const r = await receive({ id: 'test:' + crypto.randomUUID(), site: req.body.site, message: String(req.body.message || ''), sender: 'Test', sentAt: Date.now() });
  if (!r) throw new Error('Not picked up: the title "Progress Report of the Day" must be at the top');
  return { day: r.day };
}));
app.put('/api/report', wrap(req => {
  const b = req.body, r = db.reports.find(x => x.id === b.id); if (!r) throw new Error('Report not found');
  if (b.state) { if (!['confirmed', 'rejected', 'to_check'].includes(b.state)) throw new Error('Unknown choice'); if (b.state === 'confirmed' && r.error) throw new Error('Read this message first'); r.state = b.state; }
  if ('workers' in b) r.workers = amount(b.workers, 'Workers');
  if (b.status) { if (!STATUSES.includes(b.status)) throw new Error('Unknown status'); r.status = b.status; }
  if (Array.isArray(b.work)) r.work = b.work.slice(0, 50).map((w, i) => ({ ...(r.work[i] || { location: '', unit: '' }), quantity: amount(w.quantity, 'Quantity'), taskId: db.tasks.some(t => t.id === Number(w.taskId) && t.site === r.site) ? Number(w.taskId) : null })).filter(w => w.task);
  if (b.work || 'workers' in b) r.flags = r.flags.filter(f => /^(Report is for|Date in|The sender)/.test(f));
  save(); queueDay(r.day);
}));
app.post('/api/read-again', wrap(async req => { const r = await readAgain(req.body.id); if (r.error) throw new Error(r.error); }));
app.post('/api/task', wrap(req => {
  const b = req.body; siteOf(b.site); const name = String(b.name || '').trim().slice(0, 100), unit = String(b.unit || '').trim().slice(0, 20); if (!name) throw new Error('Write the task name');
  const rate = amount(b.rate, 'Rate');
  const t = db.tasks.find(x => x.site === b.site && x.name.toLowerCase() === name.toLowerCase());
  if (t) Object.assign(t, { unit, rate }); else db.tasks.push({ id: db.nextTask++, site: b.site, name, unit, rate });
  save(); refresh(b.site);
}));
app.delete('/api/task/:id', wrap(req => { const t = db.tasks.find(x => x.id === Number(req.params.id)); if (t) { db.tasks = db.tasks.filter(x => x !== t); save(); refresh(t.site); } }));
app.put('/api/wage', wrap(req => { siteOf(req.body.site).dailyWage = amount(req.body.dailyWage, 'Daily wage'); save(); refresh(req.body.site); }));
app.use((err, req, res, next) => res.status(400).json({ error: 'Request not understood' }));

const server = app.listen(config.port, '0.0.0.0', () => console.log(`Running on port ${config.port}`));
// At the report hour, write the day even if a site sent nothing
let done = '';
setInterval(() => { const h = Number(new Date().toLocaleString('en-GB', { timeZone: config.tz, hour: '2-digit', hourCycle: 'h23' })); if (h >= config.reportHour && done !== dayOf()) { done = dayOf(); queueDay(done); } }, 60e3).unref();
connect().catch(e => { wa.state = 'reconnecting'; wa.note = e.message; });
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { stop(); server.close(); setTimeout(() => process.exit(0), 1000); });
