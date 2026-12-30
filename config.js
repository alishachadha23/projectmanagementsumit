const env = process.env;
export const config = {
  port: Number(env.PORT) || 3000,
  dataDir: env.DATA_DIR || './data',
  password: env.APP_PASSWORD || '',
  groups: (env.WHATSAPP_GROUPS || 'Adani Raipur HVAC,AVPL Yadadri').split(',').map(s => s.trim()).filter(Boolean),
  claudeKey: env.ANTHROPIC_API_KEY || '',
  model: env.CLAUDE_MODEL || 'claude-haiku-5-5',
  sheetId: (env.GOOGLE_SHEET_ID || '').replace(/^-$/, ''),
  googleJson: (env.GOOGLE_SERVICE_ACCOUNT_JSON || '').replace(/^-$/, ''),
  reportHour: Number(env.REPORT_HOUR ?? 20),
  tz: 'Asia/Kolkata',
  whatsappOff: env.WHATSAPP_OFF === '1',
  production: env.NODE_ENV === 'production',
};
export const dayOf = (ms = Date.now()) => new Date(ms).toLocaleDateString('en-CA', { timeZone: config.tz });
export const isDay = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
export const norm = s => String(s || '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
