'use strict';

// Vault health: one calculation shared by GET /api/passwords/health and the dashboard, so both
// always show the same score. Works on the caller's OWN Passwords rows only. Plaintext exists
// only inside computeHealth (to rate strength and spot reuse); nothing secret is returned.

const crypto = require('crypto');
const { decrypt, encrypt } = require('shared-utils/encryption');
const { checkStrength, selectAll, logActivity } = require('shared-utils/helpers');
const { rateLimit } = require('shared-utils/security');

const DAY = 86400e3;
const OLD_DAYS = 365;
const GCM_RE = /^[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/i;

// Points a single password loses for each problem (it starts at 100, never below 0).
const PENALTY = { weak: 60, moderate: 25, reused: 35, breached: 60, old: 15, expired: 25, unencrypted: 40 };
const ISSUE_ORDER = ['breached', 'weak', 'reused', 'unencrypted', 'expired', 'moderate', 'old'];

const parseStamp = (s) => {
  if (!s) return NaN;
  const t = new Date(String(s).trim().replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? '' : 'Z')).getTime();
  return Number.isFinite(t) ? t : NaN;
};

function computeHealth(rows, nowMs = Date.now()) {
  const items = [];
  const byHash = new Map();

  for (const p of rows) {
    const stored = p.password;
    const plain = decrypt(stored);
    const item = {
      id: String(p.ROWID),
      name: p.name || '',
      username: p.username || '',
      url: p.url || '',
      category: p.category || '',
      folder_id: p.folder_id || '',
      has_password: !!stored,
      strength: null,
      issues: [],
      score: 100,
      reuse_group: null,
      breach_count: parseInt(p.breach_count, 10) || 0,
      breach_checked_time: p.breach_checked_time || null,
      changed_time: p.password_changed_time || p.created_time || null,
      expiry_date: p.expiry_date || null,
    };
    items.push(item);
    if (!stored) continue; // nothing to assess

    item.strength = checkStrength(plain);
    if (item.strength !== 'strong') item.issues.push(item.strength);
    if (!GCM_RE.test(String(stored))) item.issues.push('unencrypted');
    if (item.breach_count > 0) item.issues.push('breached');
    const exp = parseStamp(item.expiry_date);
    if (exp < nowMs) item.issues.push('expired');
    const changed = parseStamp(item.changed_time);
    if (changed && nowMs - changed > OLD_DAYS * DAY) item.issues.push('old');

    const h = crypto.createHash('sha256').update(String(plain), 'utf8').digest('hex');
    if (!byHash.has(h)) byHash.set(h, []);
    byHash.get(h).push(item);
  }

  // Reuse: same secret on two or more entries. Only a group number goes out, never the hash.
  let group = 0;
  for (const list of byHash.values()) {
    if (list.length < 2) continue;
    group += 1;
    for (const it of list) { it.reuse_group = group; it.issues.push('reused'); }
  }

  const counts = { strong: 0, moderate: 0, weak: 0, reused: 0, breached: 0, old: 0, expired: 0, unencrypted: 0, empty: 0 };
  let sum = 0, scored = 0;
  for (const it of items) {
    if (!it.has_password) { counts.empty += 1; continue; }
    counts[it.strength] += 1;
    for (const k of it.issues) if (k !== 'weak' && k !== 'moderate') counts[k] += 1;
    it.issues.sort((a, b) => ISSUE_ORDER.indexOf(a) - ISSUE_ORDER.indexOf(b));
    it.score = Math.max(0, 100 - it.issues.reduce((s, k) => s + (PENALTY[k] || 0), 0));
    sum += it.score;
    scored += 1;
  }
  const score = scored ? Math.round(sum / scored) : 100;
  const at_risk = items.filter(it => it.issues.length).length;
  return { score, total: items.length, assessed: scored, at_risk, reuse_groups: group, counts, items };
}

// Dashboard recommendations built from the same result.
function healthRecommendations(h) {
  const out = [];
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const c = h.counts;
  if (c.breached) out.push({ id: 'breached-passwords', severity: 'high', text: `${plural(c.breached, 'password')} found in known data breaches`, action: 'Change breached passwords', link: '/health?issue=breached' });
  if (c.weak) out.push({ id: 'weak-passwords', severity: 'high', text: `${plural(c.weak, 'weak password')} detected`, action: 'Review weak passwords', link: '/health?issue=weak' });
  if (c.reused) out.push({ id: 'reused-passwords', severity: 'high', text: `${plural(c.reused, 'password')} reused across entries`, action: 'Make them unique', link: '/health?issue=reused' });
  if (c.unencrypted) out.push({ id: 'unencrypted-passwords', severity: 'medium', text: `${plural(c.unencrypted, 'password')} stored without encryption`, action: 'Encrypt now', link: '/health?issue=unencrypted' });
  if (c.expired) out.push({ id: 'expired-passwords', severity: 'medium', text: `${plural(c.expired, 'password')} past the expiry date`, action: 'Rotate expired passwords', link: '/health?issue=expired' });
  if (c.moderate && h.assessed > 3) out.push({ id: 'moderate-passwords', severity: 'low', text: `${plural(c.moderate, 'password')} could be stronger`, action: 'Strengthen passwords', link: '/health?issue=moderate' });
  if (c.old) out.push({ id: 'old-passwords', severity: 'low', text: `${plural(c.old, 'password')} not changed in over a year`, action: 'Rotate old passwords', link: '/health?issue=old' });
  return out;
}

const OWN_COLS = 'ROWID, name, username, url, category, folder_id, password, created_time, expiry_date, password_changed_time, breach_count, breach_checked_time';

function registerHealth(app, { initApp, getCurrentUser }) {
  // Health of the caller's own vault.
  app.get('/api/passwords/health', async (req, res) => {
    try {
      const catalystApp = initApp(req);
      const user = await getCurrentUser(req, catalystApp);
      if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
      const rows = await selectAll(catalystApp.zcql(),
        `SELECT ${OWN_COLS} FROM Passwords WHERE owner_id = '${user.user_id}' ORDER BY ROWID`);
      const h = computeHealth(rows.map(r => r.Passwords || r));
      const checked = h.items.map(i => i.breach_checked_time).filter(Boolean).sort();
      res.json({ success: true, ...h, breach_checked_time: checked.length ? checked[0] : null, penalties: PENALTY });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // Re-encrypt the caller's own legacy plaintext rows. Owner-only by query; audited.
  app.post('/api/passwords/health/encrypt-legacy', async (req, res) => {
    try {
      const catalystApp = initApp(req);
      const user = await getCurrentUser(req, catalystApp);
      if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
      if (!rateLimit(`encrypt-legacy:${user.user_id}`, 5, 10 * 60 * 1000)) {
        return res.status(429).json({ success: false, error: 'Please wait a few minutes before trying again.' });
      }
      const rows = await selectAll(catalystApp.zcql(),
        `SELECT ROWID, owner_id, password FROM Passwords WHERE owner_id = '${user.user_id}' ORDER BY ROWID`);
      const updates = rows.map(r => r.Passwords || r)
        .filter(p => String(p.owner_id) === String(user.user_id) && p.password && !GCM_RE.test(String(p.password)))
        .map(p => ({ ROWID: String(p.ROWID), password: encrypt(p.password) }));
      const table = catalystApp.datastore().table('Passwords');
      for (let i = 0; i < updates.length; i += 200) await table.updateRows(updates.slice(i, i + 200));
      if (updates.length) {
        logActivity(catalystApp, {
          action: 'Passwords encrypted', user_id: user.user_id, user_email: user.email_id,
          details: `Encrypted ${updates.length} legacy password${updates.length === 1 ? '' : 's'}`,
        });
      }
      res.json({ success: true, encrypted: updates.length });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });
}

module.exports = { computeHealth, healthRecommendations, registerHealth, PENALTY, GCM_RE };
