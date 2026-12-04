'use strict';

// Two-factor (TOTP, RFC 6238) keys stored with a password.
// Keys live in their own table, PasswordTotp (password_id, owner_id, secret, created_time), never on
// the Passwords row: many routes read whole Passwords rows (lists, folder views, the public external
// share), and none of them must ever be able to carry a 2FA key. All access is admin-scoped and keyed
// by password_id after a permission check. The key itself never leaves the server: callers get only
// the current 6/8-digit code.
//   - add / replace / remove a key: the password's OWNER only
//   - get the current code: anyone with view access (userCanOnPassword), audited for non-owners

const crypto = require('crypto');
const { encrypt, decrypt } = require('shared-utils/encryption');
const { now, logActivity, displayName } = require('shared-utils/helpers');
const { isId, rateLimit, clip } = require('shared-utils/security');
const { userCanOnPassword } = require('shared-utils/permissions');

const TABLE = 'PasswordTotp';
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ALGOS = { SHA1: 'sha1', SHA256: 'sha256', SHA512: 'sha512' };

function base32Decode(str) {
  let bits = 0, value = 0;
  const out = [];
  for (const ch of str) {
    const v = B32.indexOf(ch);
    if (v < 0) throw new Error('bad base32');
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}

// RFC 6238 code for a config { secret (base32), algorithm, digits, period } at time `ms`.
function totpCode(cfg, ms = Date.now()) {
  const counter = Math.floor(ms / 1000 / cfg.period);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const mac = crypto.createHmac(ALGOS[cfg.algorithm] || 'sha1', base32Decode(cfg.secret)).update(buf).digest();
  const off = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 10 ** cfg.digits).padStart(cfg.digits, '0');
}

const cleanSecret = (s) => String(s || '').toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, '');

// Accepts a bare base32 key or an otpauth://totp/... URI (what setup QR codes contain).
// Returns { cfg } or { error }.
function parseTotpInput(raw) {
  const input = String(raw || '').trim();
  if (!input) return { error: 'Enter the setup key or scan the QR code' };
  if (input.length > 2048) return { error: 'That key is too long' };
  let cfg = { secret: '', algorithm: 'SHA1', digits: 6, period: 30, issuer: '', account: '' };
  if (/^otpauth:/i.test(input)) {
    let url;
    try { url = new URL(input); } catch { return { error: 'That QR code is not a valid authenticator code' }; }
    if (url.hostname.toLowerCase() !== 'totp') return { error: 'Only time-based (TOTP) codes are supported' };
    const p = url.searchParams;
    const label = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    const [labelIssuer, labelAccount] = label.includes(':') ? label.split(/:(.*)/s) : ['', label];
    cfg.secret = cleanSecret(p.get('secret'));
    cfg.algorithm = String(p.get('algorithm') || 'SHA1').toUpperCase();
    cfg.digits = parseInt(p.get('digits') || '6', 10);
    cfg.period = parseInt(p.get('period') || '30', 10);
    cfg.issuer = clip(p.get('issuer') || labelIssuer || '', 100);
    cfg.account = clip(labelAccount || '', 200);
  } else {
    cfg.secret = cleanSecret(input);
  }
  if (!cfg.secret || /[^A-Z2-7]/.test(cfg.secret)) return { error: 'The setup key should only contain letters A-Z and digits 2-7' };
  if (cfg.secret.length < 16 || cfg.secret.length > 256) return { error: 'The setup key should be 16 to 256 characters long' };
  if (!ALGOS[cfg.algorithm]) return { error: 'Unsupported algorithm' };
  if (![6, 7, 8].includes(cfg.digits)) return { error: 'Unsupported code length' };
  if (!(cfg.period >= 10 && cfg.period <= 300)) return { error: 'Unsupported code period' };
  return { cfg };
}

const codePayload = (cfg, ms = Date.now()) => {
  const remaining = cfg.period - (Math.floor(ms / 1000) % cfg.period);
  return { code: totpCode(cfg, ms), remaining, period: cfg.period, digits: cfg.digits, issuer: cfg.issuer || '' };
};

async function readKey(admin, passwordId) {
  const rows = await admin.zcql().executeZCQLQuery(
    `SELECT ROWID, secret FROM ${TABLE} WHERE password_id = '${passwordId}' ORDER BY ROWID DESC`
  ).catch(() => []);
  const row = rows[0] ? (rows[0][TABLE] || rows[0]) : null;
  if (!row) return null;
  try { return JSON.parse(decrypt(row.secret)); } catch { return null; }
}

// Ids (as strings) of the given passwords that have a 2FA key. `ownerId` = one query for "my vault".
async function totpIdSet(catalystApp, { ownerId, ids } = {}) {
  const admin = catalystApp.__admin || catalystApp;
  const out = new Set();
  const take = (rows) => rows.forEach(r => out.add(String((r[TABLE] || r).password_id)));
  try {
    if (ownerId && isId(ownerId)) {
      take(await admin.zcql().executeZCQLQuery(`SELECT password_id FROM ${TABLE} WHERE owner_id = '${ownerId}' LIMIT 0, 300`));
    }
    const clean = [...new Set((ids || []).map(String).filter(isId))];
    for (let i = 0; i < clean.length; i += 200) {
      const list = clean.slice(i, i + 200).map(x => `'${x}'`).join(',');
      take(await admin.zcql().executeZCQLQuery(`SELECT password_id FROM ${TABLE} WHERE password_id IN (${list}) LIMIT 0, 300`));
    }
  } catch (e) { console.log('totpIdSet:', e.message); }
  return out;
}

async function purgeTotp(catalystApp, passwordIds) {
  const clean = [].concat(passwordIds || []).map(String).filter(isId);
  const admin = catalystApp.__admin || catalystApp;
  for (let i = 0; i < clean.length; i += 50) {
    const list = clean.slice(i, i + 50).map(x => `'${x}'`).join(',');
    await admin.zcql().executeZCQLQuery(`DELETE FROM ${TABLE} WHERE password_id IN (${list})`)
      .catch(e => console.log('purgeTotp:', e.message));
  }
}

// One audit entry per person and password per 10 minutes (the code refreshes every 30 s).
const audited = new Map();
const shouldAudit = (key) => {
  const t = Date.now();
  if (audited.size > 5000) audited.clear();
  if ((audited.get(key) || 0) > t) return false;
  audited.set(key, t + 10 * 60 * 1000);
  return true;
};

function registerTotp(app, { initApp, getCurrentUser }) {
  async function load(req, res) {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) { res.status(401).json({ success: false, error: 'Not authenticated' }); return null; }
    const rows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT ROWID, name, owner_id, folder_id, is_active FROM Passwords WHERE ROWID = '${req.params.id}'`
    ).catch(() => []);
    const pwRow = rows[0] ? (rows[0].Passwords || rows[0]) : null;
    return { catalystApp, user, pwRow, admin: catalystApp.__admin || catalystApp, isOwner: !!pwRow && String(pwRow.owner_id) === String(user.user_id) };
  }

  // Add or replace the key (owner only). Answers with the current code so the user can confirm it matches.
  app.put('/api/passwords/:id/totp', async (req, res) => {
    try {
      const ctx = await load(req, res);
      if (!ctx) return;
      if (!ctx.isOwner) return res.status(404).json({ success: false, error: 'Password not found' });
      if (!rateLimit(`totp-set:${ctx.user.user_id}`, 20, 10 * 60 * 1000)) {
        return res.status(429).json({ success: false, error: 'Too many changes. Try again in a few minutes.' });
      }
      const { cfg, error } = parseTotpInput(req.body?.key);
      if (error) return res.status(400).json({ success: false, error });

      const id = String(ctx.pwRow.ROWID);
      await ctx.admin.zcql().executeZCQLQuery(`DELETE FROM ${TABLE} WHERE password_id = '${id}'`);
      await ctx.admin.datastore().table(TABLE).insertRow({
        password_id: id, owner_id: String(ctx.user.user_id), secret: encrypt(JSON.stringify(cfg)), created_time: now(),
      });
      logActivity(ctx.catalystApp, {
        action: 'Two-factor key added', user_id: ctx.user.user_id, user_email: ctx.user.email_id,
        password_id: id, details: `Added a two-factor key to "${ctx.pwRow.name}"`,
      });
      res.json({ success: true, has_totp: true, ...codePayload(cfg) });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.delete('/api/passwords/:id/totp', async (req, res) => {
    try {
      const ctx = await load(req, res);
      if (!ctx) return;
      if (!ctx.isOwner) return res.status(404).json({ success: false, error: 'Password not found' });
      await ctx.admin.zcql().executeZCQLQuery(`DELETE FROM ${TABLE} WHERE password_id = '${ctx.pwRow.ROWID}'`);
      logActivity(ctx.catalystApp, {
        action: 'Two-factor key removed', user_id: ctx.user.user_id, user_email: ctx.user.email_id,
        password_id: String(ctx.pwRow.ROWID), details: `Removed the two-factor key from "${ctx.pwRow.name}"`,
      });
      res.json({ success: true, has_totp: false });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // Current code. Same access as revealing the password itself.
  app.post('/api/passwords/:id/totp/code', async (req, res) => {
    try {
      const ctx = await load(req, res);
      if (!ctx) return;
      if (!rateLimit(`totp:${ctx.user.user_id}`, 120, 60 * 1000)) {
        return res.status(429).json({ success: false, error: 'Too many requests. Wait a minute and try again.' });
      }
      if (!ctx.pwRow || !(await userCanOnPassword(ctx.catalystApp, ctx.user, ctx.pwRow, 'view'))) {
        return res.status(404).json({ success: false, error: 'Password not found' });
      }
      const inactive = ctx.pwRow.is_active === false || ctx.pwRow.is_active === 'false';
      if (inactive && !ctx.isOwner) return res.status(403).json({ success: false, error: 'This password is inactive' });
      const cfg = await readKey(ctx.admin, ctx.pwRow.ROWID);
      if (!cfg) return res.status(404).json({ success: false, error: 'No two-factor key is saved for this password' });

      if (!ctx.isOwner && shouldAudit(`${ctx.user.user_id}:${ctx.pwRow.ROWID}`)) {
        logActivity(ctx.catalystApp, {
          action: 'Shared 2FA code viewed', user_id: ctx.user.user_id, user_email: ctx.user.email_id,
          password_id: String(ctx.pwRow.ROWID), details: `${displayName(ctx.user)} viewed the 2FA code of "${ctx.pwRow.name}"`,
        });
      }
      res.json({ success: true, ...codePayload(cfg) });
    } catch (e) {
      console.log('totp code error:', e.message);
      res.status(500).json({ success: false, error: 'Could not get the code' });
    }
  });
}

module.exports = { registerTotp, totpCode, parseTotpInput, totpIdSet, purgeTotp, base32Decode };
