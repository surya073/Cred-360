'use strict';

// Password history: the last KEEP previous secrets of a password, encrypted, in PasswordHistory
// (password_id, password, changed_by, changed_time, source edit|restore).
// Every read/write goes through the admin scope (ordinary roles have no rights on the table) and
// only after userCanOnPassword(..., 'edit') on the parent password, always filtered by password_id.
// Lists never carry secrets; one old value is released at a time by /reveal, which is audited.

const { encrypt, decrypt } = require('shared-utils/encryption');
const { now, logActivity, checkStrength, displayName, getAllUsersCached } = require('shared-utils/helpers');
const { isId, rateLimit } = require('shared-utils/security');
const { userCanOnPassword } = require('shared-utils/permissions');

const TABLE = 'PasswordHistory';
const KEEP = 10;
const GCM_RE = /^[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/i;
const unwrap = (r) => r[TABLE] || r;
const asCipher = (v) => (GCM_RE.test(String(v)) ? v : encrypt(v)); // legacy plaintext gets encrypted on the way in

const historyRows = async (admin, passwordId) => (await admin.zcql().executeZCQLQuery(
  `SELECT ROWID, password_id, password, changed_by, changed_time, source FROM ${TABLE} WHERE password_id = '${passwordId}' ORDER BY changed_time DESC LIMIT 0, 50`
)).map(unwrap);

// Save the secret being replaced. Call BEFORE the Passwords row is updated. Never throws:
// a failed history write must not block the edit itself.
async function recordHistory(catalystApp, pwRow, actor, source = 'edit') {
  try {
    if (!pwRow || !pwRow.password) return;
    const admin = catalystApp.__admin || catalystApp;
    const id = String(pwRow.ROWID);
    await admin.datastore().table(TABLE).insertRow({
      password_id: id, password: asCipher(pwRow.password), changed_by: String(actor.user_id), changed_time: now(), source,
    });
    const rows = await historyRows(admin, id);
    const extra = rows.slice(KEEP).map(r => String(r.ROWID));
    if (extra.length) await admin.datastore().table(TABLE).deleteRows(extra);
  } catch (e) {
    console.log('recordHistory error:', e.message);
  }
}

// Remove the history of deleted passwords (called from purgeShares, which every delete path uses).
async function purgeHistory(catalystApp, passwordIds) {
  const clean = [].concat(passwordIds || []).map(String).filter(isId);
  const admin = catalystApp.__admin || catalystApp;
  for (let i = 0; i < clean.length; i += 50) {
    const list = clean.slice(i, i + 50).map(x => `'${x}'`).join(',');
    await admin.zcql().executeZCQLQuery(`DELETE FROM ${TABLE} WHERE password_id IN (${list})`)
      .catch(e => console.log('purgeHistory:', e.message));
  }
}

function registerPasswordHistory(app, { initApp, getCurrentUser, notifyPasswordStakeholders }) {
  app.param('historyId', (req, res, next, v) => (isId(v) ? next() : res.status(400).json({ success: false, error: 'Invalid id' })));

  // Load the password and check edit access. Returns { pwRow } or sends the error response.
  async function guard(req, res) {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) { res.status(401).json({ success: false, error: 'Not authenticated' }); return null; }
    const rows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT ROWID, name, password, owner_id, folder_id, is_active, password_changed_time, created_time FROM Passwords WHERE ROWID = '${req.params.id}'`
    ).catch(() => []);
    const pwRow = rows[0] ? (rows[0].Passwords || rows[0]) : null;
    if (!pwRow || !(await userCanOnPassword(catalystApp, user, pwRow, 'edit'))) {
      // Same answer for "missing" and "not yours": no probing for password ids.
      res.status(404).json({ success: false, error: 'Password not found' });
      return null;
    }
    return { catalystApp, user, pwRow, admin: catalystApp.__admin || catalystApp };
  }

  async function oneEntry(ctx, historyId) {
    const rows = await ctx.admin.zcql().executeZCQLQuery(
      `SELECT ROWID, password_id, password, changed_by, changed_time, source FROM ${TABLE} WHERE ROWID = '${historyId}' AND password_id = '${ctx.pwRow.ROWID}'`
    ).catch(() => []);
    return rows[0] ? unwrap(rows[0]) : null;
  }

  app.get('/api/passwords/:id/history', async (req, res) => {
    try {
      const ctx = await guard(req, res);
      if (!ctx) return;
      const rows = (await historyRows(ctx.admin, ctx.pwRow.ROWID)).slice(0, KEEP);
      const users = await getAllUsersCached(ctx.catalystApp).catch(() => []);
      const byId = Object.fromEntries(users.map(u => [String(u.user_id), u]));
      const current = decrypt(ctx.pwRow.password);
      const data = rows.map(r => {
        const plain = decrypt(r.password);
        return {
          ROWID: String(r.ROWID),
          changed_time: r.changed_time,
          source: r.source || 'edit',
          changed_by: r.changed_by,
          changed_by_name: byId[String(r.changed_by)] ? displayName(byId[String(r.changed_by)]) : 'Former user',
          strength: checkStrength(plain),
          same_as_current: !!plain && plain === current,
        };
      });
      res.json({
        success: true, data, keep: KEEP,
        current_since: ctx.pwRow.password_changed_time || ctx.pwRow.created_time || null,
      });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.post('/api/passwords/:id/history/:historyId/reveal', async (req, res) => {
    try {
      const ctx = await guard(req, res);
      if (!ctx) return;
      if (!rateLimit(`reveal:${ctx.user.user_id}`, 60, 60 * 1000)) {
        return res.status(429).json({ success: false, error: 'Too many requests. Wait a minute and try again.' });
      }
      const entry = await oneEntry(ctx, req.params.historyId);
      if (!entry) return res.status(404).json({ success: false, error: 'History entry not found' });
      logActivity(ctx.catalystApp, {
        action: 'Old password viewed', user_id: ctx.user.user_id, user_email: ctx.user.email_id,
        password_id: String(ctx.pwRow.ROWID), details: `${displayName(ctx.user)} viewed an earlier version of "${ctx.pwRow.name}"`,
      });
      res.json({ success: true, password: decrypt(entry.password) });
    } catch (e) {
      console.log('history reveal error:', e.message);
      res.status(500).json({ success: false, error: 'Could not reveal this version' });
    }
  });

  app.post('/api/passwords/:id/history/:historyId/restore', async (req, res) => {
    try {
      const ctx = await guard(req, res);
      if (!ctx) return;
      if (ctx.pwRow.is_active === false || ctx.pwRow.is_active === 'false') {
        return res.status(409).json({ success: false, error: 'This password is inactive' });
      }
      const entry = await oneEntry(ctx, req.params.historyId);
      if (!entry) return res.status(404).json({ success: false, error: 'History entry not found' });
      if (decrypt(entry.password) === decrypt(ctx.pwRow.password)) {
        return res.status(409).json({ success: false, error: 'That version is already the current password' });
      }

      await recordHistory(ctx.catalystApp, ctx.pwRow, ctx.user, 'restore');
      await ctx.catalystApp.datastore().table('Passwords').updateRow({
        ROWID: String(ctx.pwRow.ROWID), password: asCipher(entry.password),
        password_changed_time: now(), breach_count: 0, breach_checked_time: '',
      });
      logActivity(ctx.catalystApp, {
        action: 'Password restored', user_id: ctx.user.user_id, user_email: ctx.user.email_id,
        password_id: String(ctx.pwRow.ROWID), details: `Restored an earlier version of "${ctx.pwRow.name}" (from ${entry.changed_time})`,
      });
      const notify_to = await notifyPasswordStakeholders(ctx.catalystApp, ctx.user, ctx.pwRow, 'password_updated',
        'Password restored', `${displayName(ctx.user)} restored an earlier version of "${ctx.pwRow.name}"`);
      res.json({ success: true, notify_to });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });
}

module.exports = { registerPasswordHistory, recordHistory, purgeHistory, KEEP };
