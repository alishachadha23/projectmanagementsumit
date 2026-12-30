// Links to WhatsApp like WhatsApp Web does. READ ONLY: this file never sends a
// message. Chats outside the chosen groups, and messages without the progress
// title, are dropped without being stored or logged.
import fs from 'node:fs';
import path from 'node:path';
import pino from 'pino';
import QRCode from 'qrcode';
import makeWASocket, { useMultiFileAuthState, DisconnectReason, normalizeMessageContent, makeCacheableSignalKeyStore, Browsers } from '@whiskeysockets/baileys';
import { config, norm } from './config.js';
import { activeSites, save } from './store.js';
import { receive, withdraw } from './reports.js';

export const wa = { state: config.whatsappOff ? 'off' : 'starting', qr: null, note: '' };
const folder = path.join(config.dataDir, 'whatsapp');
const log = pino({ level: 'silent' });
let sock, tries = 0, stopping = false, timer;

const textOf = m => { const c = normalizeMessageContent(m) || {}; return c.conversation || c.extendedTextMessage?.text || c.imageMessage?.caption || c.videoMessage?.caption || c.documentMessage?.caption || ''; };

export function matchGroups(groups) {
  for (const s of activeSites()) {
    const g = groups.filter(x => norm(x.subject) === norm(s.name));
    if (g.length === 1) s.jid = g[0].id;
    else if (g.length > 1) wa.note = `Two groups are called "${s.name}". Rename one of them.`;
  }
  save();
}

const DAY = 864e5;
export async function handle(m, now = Date.now()) {
  const site = activeSites().find(s => s.jid && s.jid === m?.key?.remoteJid);
  if (!site || !m.message) return null;
  const c = normalizeMessageContent(m.message) || {};
  const p = c.protocolMessage;
  const own = `${site.jid}:${m.key.id}`;
  if (p?.key?.id) {
    const id = `${site.jid}:${p.key.id}`;
    if (p.editedMessage) return receive({ id, site: site.name, message: textOf(p.editedMessage), sender: m.pushName, sentAt: Number(m.messageTimestamp) * 1000 });
    if (p.type === 0) withdraw(id);
    return null;
  }
  const sentAt = Number(m.messageTimestamp) * 1000;
  if (!sentAt || now - sentAt > 3 * DAY) return null;
  return receive({ id: own, site: site.name, message: textOf(m.message), sender: m.pushName || '', sentAt });
}

async function refreshGroups() {
  try { matchGroups(Object.values(await sock.groupFetchAllParticipating())); } catch { wa.note = 'Could not load the group list yet'; }
}

export async function connect() {
  if (config.whatsappOff || stopping) return;
  clearTimeout(timer);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const { state, saveCreds } = await useMultiFileAuthState(folder);
  const mine = makeWASocket({
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, log) },
    logger: log, browser: Browsers.ubuntu('Chrome'), markOnlineOnConnect: false, syncFullHistory: false,
  });
  sock = mine;
  mine.ev.on('creds.update', saveCreds);
  mine.ev.on('connection.update', async u => {
    if (mine !== sock) return;
    if (u.qr) { wa.state = 'link'; wa.qr = await QRCode.toDataURL(u.qr, { width: 320, margin: 2 }); }
    if (u.connection === 'open') { Object.assign(wa, { state: 'connected', qr: null, note: '' }); tries = 0; console.log('WhatsApp connected'); await refreshGroups(); }
    if (u.connection === 'close') {
      const code = u.lastDisconnect?.error?.output?.statusCode;
      wa.qr = null;
      if (code === DisconnectReason.loggedOut) {
        fs.rmSync(folder, { recursive: true, force: true });
        Object.assign(wa, { state: 'logged_out', note: 'WhatsApp was unlinked. Press "Link again".' });
      } else if (code === DisconnectReason.forbidden) Object.assign(wa, { state: 'blocked', note: 'WhatsApp refused this number. Check the phone before trying again.' });
      else if (code === DisconnectReason.connectionReplaced) Object.assign(wa, { state: 'replaced', note: 'Another copy of this app took over the link.' });
      else {
        wa.state = 'reconnecting';
        timer = setTimeout(() => connect().catch(e => { wa.note = e.message; }), code === DisconnectReason.restartRequired ? 500 : Math.min(3000 * 2 ** tries++, 5 * 60e3));
      }
      console.log('WhatsApp closed, code', code ?? 'none');
    }
  });
  mine.ev.on('messages.upsert', async ({ messages }) => { for (const m of messages) await handle(m).catch(e => console.error('Message error:', e.message)); });
  mine.ev.on('messages.update', async list => {
    for (const { key, update } of list) if (update?.message) await handle({ key, message: update.message, messageTimestamp: update.messageTimestamp || Date.now() / 1000, pushName: update.pushName }).catch(() => {});
  });
  mine.ev.on('groups.update', refreshGroups);
  mine.ev.on('groups.upsert', refreshGroups);
}
export async function pairingCode(number) {
  const n = String(number || '').replace(/\D/g, '');
  if (n.length < 11 || n.length > 15) throw new Error('Enter the number with country code, e.g. 91 98xxxxxxxx');
  if (!sock || wa.state !== 'link') throw new Error('Wait for the QR code to appear, then try again');
  return sock.requestPairingCode(n);
}
export async function relink() { if (['logged_out', 'replaced', 'blocked'].includes(wa.state)) { Object.assign(wa, { state: 'starting', note: '' }); await connect(); } }
export function stop() { stopping = true; clearTimeout(timer); try { sock?.end?.(); } catch {} }
setInterval(() => { if (wa.state === 'connected') refreshGroups(); }, 30 * 60e3).unref();
