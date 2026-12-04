'use strict';

// Temporary access: ask for a password, the owner approves for a fixed time, access ends by itself.
// Registered onto the main Express app (see index.js): require('./accessRequests')(app, { upsertShare }).
//
// Data Store table `AccessRequests` (all varchar except duration_hours int):
//   requester_id, requester_email, approver_id, password_id, item_name, reason, duration_hours,
//   permissions, status, decided_by, decided_time, decision_note, share_id, access_until, created_time
// Rows are read and written with the admin scope (ordinary roles have no table permissions) and every
// query is scoped in its WHERE to the caller (requester or approver), so nobody sees other people's
// requests.
//
// An approval creates (or extends) an ordinary user share in PasswordShares with an `expiry`, so the
// existing access checks (userCanOnPassword / shareIsActive) enforce the end time and the existing
// expiry reminders cover it. Nothing here grants access by itself.
//
// What a requester can name:
//  - a password they were shared before (a user share for their e-mail exists, expired or not), or
//  - a person plus a free-text description ("AWS staging root login"); that person then picks one of
//    their own passwords when approving. Password names and ids of other people are never revealed.

const catalyst = require('zcatalyst-sdk-node');
const { getCurrentUser, now, notify, displayName, getAllUsersCached, logActivity, selectAll } = require('shared-utils/helpers');
const { can, roleOf } = require('shared-utils/roles');
const { clip, rateLimit, isId } = require('shared-utils/security');

const TABLE = 'AccessRequests';
const DURATIONS = [1, 4, 8, 24, 72, 168];          // hours: 1h, 4h, 8h, 1 day, 3 days, 7 days
const PERMS = { view: 'view', edit: 'view,edit' };  // temporary access never includes delete
const MAX_PENDING = 10;                            // open requests per requester
const TEXT_MAX = 255;                              // varchar limit of reason / decision_note

const unwrap = (r) => r[TABLE] || r;
const adminApp = (req) => catalyst.initialize(req, { scope: 'admin' });
const isAdmin = (u) => roleOf(u) === 'Admin';
const q = (v) => String(v ?? '').replace(/'/g, "''");
const stampIn = (hours) => new Date(Date.now() + hours * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
const durationText = (h) => (h % 24 === 0 ? `${h / 24} day${h === 24 ? '' : 's'}` : `${h} hour${h === 1 ? '' : 's'}`);

const readDuration = (v) => { const n = Number(v); return DURATIONS.includes(n) ? n : null; };
const readPerms = (v) => (v === 'edit' || v === 'view,edit' ? PERMS.edit : v == null || v === '' || v === 'view' ? PERMS.view : null);

async function loadRequest(req, id) {
  const rows = await adminApp(req).zcql().executeZCQLQuery(`SELECT * FROM ${TABLE} WHERE ROWID = ${id}`).catch(() => []);
  return rows[0] ? unwrap(rows[0]) : null;
}

async function loadPassword(catalystApp, id) {
  const rows = await catalystApp.zcql().executeZCQLQuery(`SELECT ROWID, name, owner_id, is_active FROM Passwords WHERE ROWID = ${id}`).catch(() => []);
  return rows[0] ? (rows[0].Passwords || rows[0]) : null;
}

const isInactive = (row) => row && (row.is_active === false || row.is_active === 'false');

async function directShare(catalystApp, passwordId, email) {
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT ROWID, expiry, permissions, created_by FROM PasswordShares WHERE password_id = '${passwordId}' AND share_type = 'user' AND shared_with = '${q(email)}' LIMIT 1`
  ).catch(() => []);
  return rows[0] ? (rows[0].PasswordShares || rows[0]) : null;
}

module.exports = function registerAccessRequests(app, { upsertShare }) {
  const auth = async (req, res) => {
    const catalystApp = catalyst.initialize(req);
    // notify() / logActivity() write through `__admin` (ordinary roles cannot insert those rows).
    let admin;
    Object.defineProperty(catalystApp, '__admin', { get: () => (admin = admin || adminApp(req)) });
    const user = await getCurrentUser(req, catalystApp);
    if (!user) { res.status(401).json({ success: false, error: 'Not authenticated' }); return {}; }
    return { catalystApp, user };
  };

  // ── list ────────────────────────────────────────────────────────────────────
  // ?box=incoming (requests addressed to me) | outgoing (requests I made). Bounded to 600 rows.
  app.get('/api/access-requests', async (req, res) => {
    try {
      const { catalystApp, user } = await auth(req, res);
      if (!user) return;
      const box = req.query.box === 'outgoing' ? 'outgoing' : 'incoming';
      const col = box === 'outgoing' ? 'requester_id' : 'approver_id';
      const zcql = adminApp(req).zcql();
      const rows = (await selectAll(zcql, `SELECT * FROM ${TABLE} WHERE ${col} = '${user.user_id}' ORDER BY ROWID DESC`, 300, 2)).map(unwrap);

      // An approved request whose share was revoked early (Share Manager) shows as ended.
      const stamp = now();
      const live = rows.filter(r => r.status === 'approved' && r.share_id && isId(r.share_id) && String(r.access_until || '') > stamp);
      let present = new Set();
      if (live.length) {
        const found = await catalystApp.zcql().executeZCQLQuery(
          `SELECT ROWID FROM PasswordShares WHERE ROWID IN (${live.map(r => r.share_id).slice(0, 200).join(',')})`
        ).catch(() => null);
        present = found ? new Set(found.map(f => String((f.PasswordShares || f).ROWID))) : new Set(live.map(r => String(r.share_id)));
      }

      const users = await getAllUsersCached(catalystApp).catch(() => []);
      const nameOf = (id) => { const u = users.find(x => String(x.user_id) === String(id)); return u ? displayName(u) : 'Former user'; };

      const data = rows.map(r => {
        let state = r.status;
        if (r.status === 'approved') {
          if (String(r.access_until || '') <= stamp) state = 'expired';
          else if (!present.has(String(r.share_id))) state = 'ended';
          else state = 'active';
        }
        return {
          ROWID: r.ROWID, state, status: r.status,
          requester_id: r.requester_id, requester_name: nameOf(r.requester_id),
          approver_id: r.approver_id, approver_name: nameOf(r.approver_id),
          password_id: r.password_id || '', item_name: r.item_name || '', reason: r.reason || '',
          duration_hours: Number(r.duration_hours) || null, permissions: r.permissions || 'view',
          decided_time: r.decided_time || '', decision_note: r.decision_note || '',
          access_until: r.access_until || '', created_time: r.created_time || '',
        };
      });
      res.json({ success: true, data, pending: data.filter(d => d.state === 'pending').length });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // What the request form can offer: passwords I was shared before (for "request again").
  app.get('/api/access-requests/options', async (req, res) => {
    try {
      const { catalystApp, user } = await auth(req, res);
      if (!user) return;
      const shares = (await selectAll(catalystApp.zcql(),
        `SELECT password_id, expiry FROM PasswordShares WHERE share_type = 'user' AND shared_with = '${q(user.email_id)}' ORDER BY ROWID DESC`, 300, 2
      ).catch(() => [])).map(r => r.PasswordShares || r);
      const ids = [...new Set(shares.map(s => String(s.password_id)).filter(isId))].slice(0, 200);
      let items = [];
      if (ids.length) {
        const pw = await catalystApp.zcql().executeZCQLQuery(`SELECT ROWID, name, owner_id, is_active FROM Passwords WHERE ROWID IN (${ids.join(',')})`).catch(() => []);
        const users = await getAllUsersCached(catalystApp).catch(() => []);
        const stamp = now();
        items = pw.map(r => r.Passwords || r).filter(p => !isInactive(p) && String(p.owner_id) !== String(user.user_id)).map(p => {
          const s = shares.find(x => String(x.password_id) === String(p.ROWID));
          const owner = users.find(u => String(u.user_id) === String(p.owner_id));
          return {
            password_id: String(p.ROWID), name: p.name, owner_id: String(p.owner_id), owner_name: owner ? displayName(owner) : 'Owner',
            access: !s?.expiry ? 'permanent' : String(s.expiry) > stamp ? 'temporary' : 'expired', expiry: s?.expiry || null,
          };
        }).filter(i => i.access !== 'permanent');
      }
      res.json({ success: true, data: { items, durations: DURATIONS } });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // ── request ─────────────────────────────────────────────────────────────────
  app.post('/api/access-requests', async (req, res) => {
    try {
      const { catalystApp, user } = await auth(req, res);
      if (!user) return;
      if (!rateLimit(`access-req:${user.user_id}`, 20, 60 * 60 * 1000)) {
        return res.status(429).json({ success: false, error: 'Too many requests, try again later' });
      }
      const b = req.body || {};
      const hours = readDuration(b.duration_hours);
      if (!hours) return res.status(400).json({ success: false, error: 'Choose how long you need access for' });
      const perms = readPerms(b.permissions);
      if (!perms) return res.status(400).json({ success: false, error: 'Invalid access level' });
      const reason = clip(b.reason, TEXT_MAX);
      if (reason.length < 3) return res.status(400).json({ success: false, error: 'Say briefly why you need access' });

      let approverId, passwordId = '', itemName;
      if (b.password_id != null && b.password_id !== '') {
        passwordId = String(b.password_id);
        if (!isId(passwordId)) return res.status(400).json({ success: false, error: 'Invalid password' });
        // Only passwords this person was shared before can be named (no probing of other ids).
        const share = await directShare(catalystApp, passwordId, user.email_id);
        if (!share) return res.status(403).json({ success: false, error: 'Pick the owner and describe what you need instead' });
        const pw = await loadPassword(catalystApp, passwordId);
        if (!pw) return res.status(404).json({ success: false, error: 'Password not found' });
        if (isInactive(pw)) return res.status(400).json({ success: false, error: 'This password is paused by its owner' });
        if (String(pw.owner_id) === String(user.user_id)) return res.status(400).json({ success: false, error: 'You own this password' });
        if (!share.expiry) return res.status(409).json({ success: false, error: 'You already have permanent access to this password' });
        approverId = String(pw.owner_id);
        itemName = clip(pw.name, 200);
      } else {
        approverId = String(b.approver_id || '');
        if (!isId(approverId)) return res.status(400).json({ success: false, error: 'Choose who to ask' });
        if (approverId === String(user.user_id)) return res.status(400).json({ success: false, error: 'You cannot ask yourself' });
        itemName = clip(b.item_name, 200);
        if (itemName.length < 2) return res.status(400).json({ success: false, error: 'Describe what you need access to' });
        const users = await getAllUsersCached(catalystApp).catch(() => []);
        if (!users.some(u => String(u.user_id) === approverId)) return res.status(404).json({ success: false, error: 'That person is not in this workspace' });
      }

      const zcql = adminApp(req).zcql();
      const open = await zcql.executeZCQLQuery(
        `SELECT ROWID, approver_id, password_id, item_name FROM ${TABLE} WHERE requester_id = '${user.user_id}' AND status = 'pending' LIMIT ${MAX_PENDING}`
      ).catch(() => []);
      const mine = open.map(unwrap);
      const dup = mine.some(r => String(r.approver_id) === approverId &&
        (passwordId ? String(r.password_id) === passwordId : !r.password_id && String(r.item_name || '').toLowerCase() === itemName.toLowerCase()));
      if (dup) return res.status(409).json({ success: false, error: 'You already have an open request for this' });
      if (mine.length >= MAX_PENDING) return res.status(429).json({ success: false, error: `You can have at most ${MAX_PENDING} open requests` });

      const row = await adminApp(req).datastore().table(TABLE).insertRow({
        requester_id: String(user.user_id), requester_email: user.email_id, approver_id: approverId,
        password_id: passwordId, item_name: itemName, reason, duration_hours: hours, permissions: perms,
        status: 'pending', created_time: now(),
      });

      const actor = displayName(user);
      const notify_to = await notify(catalystApp, {
        event_type: 'access_requested', ref_id: row.ROWID, ref_name: itemName, actor_id: user.user_id, actor_name: actor,
        title: 'Access requested',
        details: `${actor} asks for ${perms === PERMS.edit ? 'view and edit' : 'view'} access to "${itemName}" for ${durationText(hours)}: ${reason}`,
      }, [{ type: 'user', id: approverId }]);

      logActivity(catalystApp, {
        action: 'Access requested', user_id: user.user_id, user_email: user.email_id, password_id: passwordId,
        details: `Asked for ${durationText(hours)} access to "${itemName}"`,
      });
      res.json({ success: true, data: { ROWID: row.ROWID, status: 'pending' }, notify_to });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // ── approve ─────────────────────────────────────────────────────────────────
  app.post('/api/access-requests/:id/approve', async (req, res) => {
    try {
      const { catalystApp, user } = await auth(req, res);
      if (!user) return;
      const r = await loadRequest(req, req.params.id);
      if (!r || String(r.approver_id) !== String(user.user_id)) return res.status(404).json({ success: false, error: 'Request not found' });
      if (r.status !== 'pending') return res.status(409).json({ success: false, error: 'This request was already handled' });
      if (!can(user, 'passwords.share')) return res.status(403).json({ success: false, error: 'Your role cannot share passwords' });

      const b = req.body || {};
      const passwordId = String(r.password_id || b.password_id || '');
      if (!isId(passwordId)) return res.status(400).json({ success: false, error: 'Choose which password to share' });
      const pw = await loadPassword(catalystApp, passwordId);
      if (!pw) return res.status(404).json({ success: false, error: 'Password not found' });
      if (String(pw.owner_id) !== String(user.user_id) && !isAdmin(user)) {
        return res.status(403).json({ success: false, error: 'You can only grant access to your own passwords' });
      }
      if (isInactive(pw)) return res.status(400).json({ success: false, error: 'Turn this password back on before sharing it' });

      const hours = b.duration_hours != null ? readDuration(b.duration_hours) : readDuration(r.duration_hours);
      if (!hours) return res.status(400).json({ success: false, error: 'Invalid duration' });
      const perms = b.permissions != null ? readPerms(b.permissions) : readPerms(r.permissions);
      if (!perms) return res.status(400).json({ success: false, error: 'Invalid access level' });

      const users = await getAllUsersCached(catalystApp).catch(() => []);
      const requester = users.find(u => String(u.user_id) === String(r.requester_id));
      if (!requester) return res.status(410).json({ success: false, error: 'That person is no longer in this workspace' });
      if (String(pw.owner_id) === String(requester.user_id)) return res.status(400).json({ success: false, error: 'They own this password' });

      // Never turn a permanent share into a temporary one.
      const existing = await directShare(catalystApp, passwordId, requester.email_id);
      if (existing && !existing.expiry) return res.status(409).json({ success: false, error: 'They already have permanent access to this password' });

      const until = stampIn(hours);
      const { row: share } = await upsertShare(catalystApp, user, {
        itemId: passwordId, shareType: 'user', target: { stored: requester.email_id }, perms: perms.split(','),
        expiry: until, description: `Temporary access (request #${r.ROWID})`,
      });
      const note = clip(b.note, TEXT_MAX);
      await adminApp(req).datastore().table(TABLE).updateRow({
        ROWID: String(r.ROWID), status: 'approved', password_id: passwordId, item_name: clip(pw.name, 200),
        duration_hours: hours, permissions: perms, decided_by: String(user.user_id), decided_time: now(),
        decision_note: note, share_id: String(share.ROWID || existing?.ROWID || ''), access_until: until,
      });

      const actor = displayName(user);
      const notify_to = await notify(catalystApp, {
        event_type: 'access_granted', ref_id: passwordId, ref_name: pw.name, actor_id: user.user_id, actor_name: actor,
        title: 'Access granted',
        details: `${actor} gave you ${perms === PERMS.edit ? 'view and edit' : 'view'} access to "${pw.name}" for ${durationText(hours)}${note ? `: ${note}` : ''}`,
      }, [{ type: 'user', id: requester.user_id }]);

      logActivity(catalystApp, {
        action: 'Temporary access granted', user_id: user.user_id, user_email: user.email_id, password_id: passwordId,
        details: `"${pw.name}" shared with ${requester.email_id} for ${durationText(hours)} (until ${until} UTC)`,
      });
      res.json({ success: true, data: { ROWID: r.ROWID, access_until: until }, notify_to });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // ── deny / cancel / end ─────────────────────────────────────────────────────
  app.post('/api/access-requests/:id/deny', async (req, res) => {
    try {
      const { catalystApp, user } = await auth(req, res);
      if (!user) return;
      const r = await loadRequest(req, req.params.id);
      if (!r || String(r.approver_id) !== String(user.user_id)) return res.status(404).json({ success: false, error: 'Request not found' });
      if (r.status !== 'pending') return res.status(409).json({ success: false, error: 'This request was already handled' });
      const note = clip(req.body?.note, TEXT_MAX);
      await adminApp(req).datastore().table(TABLE).updateRow({
        ROWID: String(r.ROWID), status: 'denied', decided_by: String(user.user_id), decided_time: now(), decision_note: note,
      });
      const actor = displayName(user);
      const notify_to = await notify(catalystApp, {
        event_type: 'access_denied', ref_id: r.ROWID, ref_name: r.item_name, actor_id: user.user_id, actor_name: actor,
        title: 'Access request declined', details: `${actor} declined your request for "${r.item_name}"${note ? `: ${note}` : ''}`,
      }, [{ type: 'user', id: r.requester_id }]);
      logActivity(catalystApp, {
        action: 'Access request declined', user_id: user.user_id, user_email: user.email_id, password_id: r.password_id || '',
        details: `Declined a request for "${r.item_name}"`,
      });
      res.json({ success: true, notify_to });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.post('/api/access-requests/:id/cancel', async (req, res) => {
    try {
      const { user } = await auth(req, res);
      if (!user) return;
      const r = await loadRequest(req, req.params.id);
      if (!r || String(r.requester_id) !== String(user.user_id)) return res.status(404).json({ success: false, error: 'Request not found' });
      if (r.status !== 'pending') return res.status(409).json({ success: false, error: 'This request was already handled' });
      await adminApp(req).datastore().table(TABLE).updateRow({ ROWID: String(r.ROWID), status: 'cancelled', decided_time: now() });
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // End granted access now: the requester ("I'm done"), the approver, or an Admin.
  app.post('/api/access-requests/:id/end', async (req, res) => {
    try {
      const { catalystApp, user } = await auth(req, res);
      if (!user) return;
      const r = await loadRequest(req, req.params.id);
      const mineAsRequester = r && String(r.requester_id) === String(user.user_id);
      const mineAsApprover = r && String(r.approver_id) === String(user.user_id);
      if (!r || (!mineAsRequester && !mineAsApprover && !isAdmin(user))) return res.status(404).json({ success: false, error: 'Request not found' });
      if (r.status !== 'approved') return res.status(409).json({ success: false, error: 'There is no active access to end' });

      // Delete the share only if it is still the temporary one this request created.
      if (isId(r.share_id)) {
        const rows = await catalystApp.zcql().executeZCQLQuery(
          `SELECT ROWID, password_id, shared_with, share_type, expiry FROM PasswordShares WHERE ROWID = ${r.share_id}`
        ).catch(() => []);
        const s = rows[0] ? (rows[0].PasswordShares || rows[0]) : null;
        if (s && s.share_type === 'user' && s.expiry && String(s.password_id) === String(r.password_id) &&
            String(s.shared_with).toLowerCase() === String(r.requester_email || '').toLowerCase()) {
          await adminApp(req).datastore().table('PasswordShares').deleteRow(String(s.ROWID));
        }
      }
      await adminApp(req).datastore().table(TABLE).updateRow({ ROWID: String(r.ROWID), status: 'ended', access_until: now() });

      const actor = displayName(user);
      const other = mineAsRequester ? r.approver_id : r.requester_id;
      const notify_to = await notify(catalystApp, {
        event_type: 'access_ended', ref_id: r.password_id, ref_name: r.item_name, actor_id: user.user_id, actor_name: actor,
        title: 'Temporary access ended',
        details: mineAsRequester ? `${actor} finished with "${r.item_name}" and ended their access` : `${actor} ended your temporary access to "${r.item_name}"`,
      }, [{ type: 'user', id: other }]);
      logActivity(catalystApp, {
        action: 'Temporary access ended', user_id: user.user_id, user_email: user.email_id, password_id: r.password_id || '',
        details: `Ended temporary access to "${r.item_name}" for ${r.requester_email}`,
      });
      res.json({ success: true, notify_to });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });
};
