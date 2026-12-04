'use strict';

// Credential sets: one item made of ordered, typed fields (e.g. "Stripe API": label, URL, client id,
// secret key). Tables:
//   CredentialSets       (name, description, owner_id, fields = encrypted JSON, field_count, secret_count,
//                         created_time, updated_time, updated_by)
//   CredentialSetShares  (set_id, share_type user|team, shared_with = e-mail | team id, permissions
//                         'view' | 'view,edit', expiry UTC or null, created_by, created_time, is_viewed)
// Both tables are read/written only through the admin scope, always filtered by owner / set id /
// recipient after an access check (ordinary roles have no table permissions).
// The whole field list is encrypted at rest. Reads return secret fields as { value: null, has_value };
// each secret is released alone by /fields/:fieldKey/reveal (audited for non-owners).
// Only the owner shares, renames sharing, or deletes; 'edit' sharees may change fields.

const crypto = require('crypto');
const { encrypt, decrypt } = require('shared-utils/encryption');
const { now, logActivity, displayName, getAllUsersCached, notify, selectAll } = require('shared-utils/helpers');
const { isId, rateLimit, clip } = require('shared-utils/security');
const { can } = require('shared-utils/roles');
const { getUserTeamIds } = require('shared-utils/permissions');

const SETS = 'CredentialSets';
const SHARES = 'CredentialSetShares';
const TYPES = ['label', 'text', 'secret', 'url', 'note'];
const VALUE_MAX = { label: 0, text: 1000, url: 1000, secret: 4000, note: 4000 };
const MAX_FIELDS = 40;
const STORE_MAX = 10000;            // the 'fields' text column
const FIELD_KEY = /^f[a-z0-9]{6,15}$/;
const DAY = 86400e3;

const u = (r, t) => r[t] || r;
const q = (s) => String(s).replace(/'/g, "''");
const stamp = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
const active = (s) => !s.expiry || new Date(String(s.expiry).replace(' ', 'T') + 'Z') > new Date();
const permsOf = (s) => String(s.permissions || '').split(',').map(x => x.trim()).filter(Boolean);
const newKey = () => 'f' + crypto.randomBytes(5).toString('hex');

function readFields(row) {
  if (!row || !row.fields) return [];
  try { const v = JSON.parse(decrypt(row.fields)); return Array.isArray(v) ? v : []; } catch { return []; }
}

// Validate client fields; secrets sent as null/undefined keep the stored value of the same field.
function cleanFields(input, previous = []) {
  if (!Array.isArray(input)) return { error: 'Fields are missing' };
  if (input.length === 0) return { error: 'Add at least one field' };
  if (input.length > MAX_FIELDS) return { error: `A set can have up to ${MAX_FIELDS} fields` };
  const prev = new Map(previous.map(f => [f.id, f]));
  const seen = new Set();
  const out = [];
  for (const f of input) {
    if (!f || typeof f !== 'object') return { error: 'Invalid field' };
    const type = String(f.type || '');
    if (!TYPES.includes(type)) return { error: 'Unknown field type' };
    let id = FIELD_KEY.test(String(f.id || '')) ? String(f.id) : newKey();
    if (seen.has(id)) id = newKey();
    seen.add(id);
    const label = clip(f.label, 60);
    if (!label) return { error: type === 'label' ? 'A section label needs text' : 'Every field needs a name' };
    if (type === 'label') { out.push({ id, type, label }); continue; }
    let value;
    if (type === 'secret' && (f.value === null || f.value === undefined)) {
      const old = prev.get(id);
      value = old && old.type === 'secret' ? old.value || '' : '';
    } else {
      value = String(f.value ?? '');
      if (type !== 'note' && type !== 'secret') value = value.trim();
      if (value.length > VALUE_MAX[type]) return { error: `"${label}" is too long (max ${VALUE_MAX[type]} characters)` };
    }
    out.push({ id, type, label, value });
  }
  const stored = encrypt(JSON.stringify(out));
  if (stored.length > STORE_MAX) return { error: 'This set holds too much text. Split it into two sets.' };
  return {
    fields: out, stored,
    field_count: out.filter(f => f.type !== 'label').length,
    secret_count: out.filter(f => f.type === 'secret').length,
  };
}

// What the browser gets: secret values never included.
const publicFields = (fields) => fields.map(f => (f.type === 'secret'
  ? { id: f.id, type: f.type, label: f.label, value: null, has_value: !!f.value }
  : { ...f }));

function registerCredentialSets(app, { initApp, getCurrentUser, resolveShareTarget, isTeamMemberOf }) {
  app.param('fieldKey', (req, res, next, v) => (FIELD_KEY.test(String(v)) ? next() : res.status(400).json({ success: false, error: 'Invalid field' })));

  async function ctxOf(req, res) {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) { res.status(401).json({ success: false, error: 'Not authenticated' }); return null; }
    return { catalystApp, user, admin: catalystApp.__admin || catalystApp, me: String(user.user_id) };
  }

  async function loadSet(ctx, id) {
    const rows = await ctx.admin.zcql().executeZCQLQuery(`SELECT * FROM ${SETS} WHERE ROWID = '${id}'`).catch(() => []);
    return rows[0] ? u(rows[0], SETS) : null;
  }

  // The caller's active share rows for a set (direct or via a team).
  async function myShares(ctx, setId) {
    const teamIds = (await getUserTeamIds(ctx.catalystApp, ctx.me).catch(() => [])).map(String).filter(isId);
    const who = [`'${q(ctx.user.email_id)}'`, ...teamIds.map(t => `'${t}'`)].join(',');
    const rows = await ctx.admin.zcql().executeZCQLQuery(
      `SELECT ROWID, share_type, shared_with, permissions, expiry, is_viewed FROM ${SHARES} WHERE set_id = '${setId}' AND shared_with IN (${who})`
    ).catch(() => []);
    return rows.map(r => u(r, SHARES)).filter(s =>
      active(s) && ((s.share_type === 'user' && String(s.shared_with).toLowerCase() === String(ctx.user.email_id).toLowerCase())
        || (s.share_type === 'team' && teamIds.includes(String(s.shared_with)))));
  }

  // { set, perms: Set, isOwner } or sends 404 (same answer for "missing" and "not allowed").
  async function access(ctx, res, id, need) {
    const set = await loadSet(ctx, id);
    if (set) {
      if (String(set.owner_id) === ctx.me) return { set, isOwner: true, perms: new Set(['view', 'edit', 'delete', 'share']), shares: [] };
      const shares = await myShares(ctx, id);
      const perms = new Set(shares.flatMap(permsOf));
      if (perms.has(need)) return { set, isOwner: false, perms, shares };
    }
    res.status(404).json({ success: false, error: 'Credential set not found' });
    return null;
  }

  const summary = (s, extra = {}) => ({
    ROWID: String(s.ROWID), name: s.name, description: s.description || '', owner_id: String(s.owner_id),
    field_count: parseInt(s.field_count, 10) || 0, secret_count: parseInt(s.secret_count, 10) || 0,
    created_time: s.created_time, updated_time: s.updated_time || s.created_time, ...extra,
  });

  const userMap = async (catalystApp) => {
    const users = await getAllUsersCached(catalystApp).catch(() => []);
    return {
      byId: Object.fromEntries(users.map(x => [String(x.user_id), x])),
      byEmail: Object.fromEntries(users.map(x => [String(x.email_id || '').toLowerCase(), x])),
    };
  };
  const teamNames = async (ctx, ids) => {
    const clean = [...new Set(ids.map(String).filter(isId))];
    if (!clean.length) return {};
    const rows = await ctx.admin.zcql().executeZCQLQuery(`SELECT ROWID, name FROM Teams WHERE ROWID IN (${clean.slice(0, 200).join(',')})`).catch(() => []);
    return Object.fromEntries(rows.map(r => u(r, 'Teams')).map(t => [String(t.ROWID), t.name]));
  };

  // ── shares I created (Share Manager) ── registered before /:id routes
  app.get('/api/credential-sets/shares/mine', async (req, res) => {
    try {
      const ctx = await ctxOf(req, res);
      if (!ctx) return;
      const rows = (await selectAll(ctx.admin.zcql(), `SELECT * FROM ${SHARES} WHERE created_by = '${ctx.me}' ORDER BY ROWID DESC`)).map(r => u(r, SHARES));
      const setIds = [...new Set(rows.map(s => String(s.set_id)).filter(isId))];
      const sets = {};
      for (let i = 0; i < setIds.length; i += 200) {
        const part = await ctx.admin.zcql().executeZCQLQuery(`SELECT ROWID, name, owner_id FROM ${SETS} WHERE ROWID IN (${setIds.slice(i, i + 200).join(',')})`).catch(() => []);
        part.map(r => u(r, SETS)).forEach(s => { sets[String(s.ROWID)] = s; });
      }
      const { byEmail } = await userMap(ctx.catalystApp);
      const teams = await teamNames(ctx, rows.filter(s => s.share_type === 'team').map(s => s.shared_with));
      const data = rows.filter(s => sets[String(s.set_id)]).map(s => ({
        ROWID: String(s.ROWID), set_id: String(s.set_id), set_name: sets[String(s.set_id)].name,
        share_type: s.share_type, shared_with: s.shared_with,
        shared_with_label: s.share_type === 'team' ? (teams[String(s.shared_with)] || 'Team') : (byEmail[String(s.shared_with).toLowerCase()] ? displayName(byEmail[String(s.shared_with).toLowerCase()]) : s.shared_with),
        permissions: permsOf(s), expiry: s.expiry || null, is_expired: !active(s),
        is_viewed: s.is_viewed === 'true', created_time: s.created_time,
      }));
      res.json({ success: true, data });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.delete('/api/credential-sets/shares/expired/mine', async (req, res) => {
    try {
      const ctx = await ctxOf(req, res);
      if (!ctx) return;
      const rows = (await selectAll(ctx.admin.zcql(), `SELECT ROWID, expiry FROM ${SHARES} WHERE created_by = '${ctx.me}' AND expiry IS NOT NULL ORDER BY ROWID`)).map(r => u(r, SHARES));
      const ids = rows.filter(s => !active(s)).map(s => String(s.ROWID));
      for (let i = 0; i < ids.length; i += 200) await ctx.admin.datastore().table(SHARES).deleteRows(ids.slice(i, i + 200));
      res.json({ success: true, removed: ids.length });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // Revoke one share. Only the set's owner.
  app.delete('/api/credential-sets/shares/:shareId', async (req, res) => {
    try {
      const ctx = await ctxOf(req, res);
      if (!ctx) return;
      const rows = await ctx.admin.zcql().executeZCQLQuery(`SELECT * FROM ${SHARES} WHERE ROWID = '${req.params.shareId}'`).catch(() => []);
      const share = rows[0] ? u(rows[0], SHARES) : null;
      const set = share ? await loadSet(ctx, share.set_id) : null;
      if (!share || !set || String(set.owner_id) !== ctx.me) return res.status(404).json({ success: false, error: 'Share not found' });
      await ctx.admin.datastore().table(SHARES).deleteRow(String(share.ROWID));
      logActivity(ctx.catalystApp, {
        action: 'Credential set share revoked', user_id: ctx.me, user_email: ctx.user.email_id, password_id: String(set.ROWID),
        details: `Stopped sharing "${set.name}" with ${share.share_type === 'team' ? 'a team' : share.shared_with}`,
      });
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // ── list: mine + shared with me ──
  app.get('/api/credential-sets', async (req, res) => {
    try {
      const ctx = await ctxOf(req, res);
      if (!ctx) return;
      const zcql = ctx.admin.zcql();
      const COLS = 'ROWID, name, description, owner_id, field_count, secret_count, created_time, updated_time';
      const teamIds = (await getUserTeamIds(ctx.catalystApp, ctx.me).catch(() => [])).map(String).filter(isId);
      const who = [`'${q(ctx.user.email_id)}'`, ...teamIds.map(t => `'${t}'`)].join(',');
      const [mineRows, myShareRows, toMeRows] = await Promise.all([
        selectAll(zcql, `SELECT ${COLS} FROM ${SETS} WHERE owner_id = '${ctx.me}' ORDER BY ROWID DESC`),
        selectAll(zcql, `SELECT set_id, expiry FROM ${SHARES} WHERE created_by = '${ctx.me}' ORDER BY ROWID`),
        selectAll(zcql, `SELECT set_id, share_type, shared_with, permissions, expiry FROM ${SHARES} WHERE shared_with IN (${who}) ORDER BY ROWID`),
      ]);
      const shareCount = {};
      myShareRows.map(r => u(r, SHARES)).filter(active).forEach(s => { shareCount[s.set_id] = (shareCount[s.set_id] || 0) + 1; });
      const mine = mineRows.map(r => summary(u(r, SETS), { is_owner: true, share_count: shareCount[String(u(r, SETS).ROWID)] || 0 }));

      // Shared with me: merge permissions per set across direct + team shares; access lasts as long
      // as the longest share (a permanent one means no end).
      const grants = {};
      toMeRows.map(r => u(r, SHARES)).filter(s => active(s) &&
        ((s.share_type === 'user' && String(s.shared_with).toLowerCase() === String(ctx.user.email_id).toLowerCase())
          || (s.share_type === 'team' && teamIds.includes(String(s.shared_with)))))
        .forEach(s => {
          const g = grants[s.set_id] || (grants[s.set_id] = { perms: new Set(), expiry: null, forever: false, via: new Set() });
          permsOf(s).forEach(p => g.perms.add(p));
          g.via.add(s.share_type);
          if (!s.expiry) g.forever = true;
          else if (!g.expiry || s.expiry > g.expiry) g.expiry = s.expiry;
        });
      const ids = Object.keys(grants).filter(isId);
      const sharedRows = [];
      for (let i = 0; i < ids.length; i += 200) {
        sharedRows.push(...(await zcql.executeZCQLQuery(`SELECT ${COLS} FROM ${SETS} WHERE ROWID IN (${ids.slice(i, i + 200).join(',')})`).catch(() => [])));
      }
      const { byId } = await userMap(ctx.catalystApp);
      const shared = sharedRows.map(r => u(r, SETS)).filter(s => String(s.owner_id) !== ctx.me).map(s => {
        const g = grants[String(s.ROWID)];
        const owner = byId[String(s.owner_id)];
        return summary(s, {
          is_owner: false, permissions: [...g.perms], access_until: g.forever ? null : g.expiry, via_team: g.via.has('team'),
          owner_name: owner ? displayName(owner) : 'Unknown user',
        });
      });
      res.json({ success: true, mine, shared });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.post('/api/credential-sets', async (req, res) => {
    try {
      const ctx = await ctxOf(req, res);
      if (!ctx) return;
      if (!can(ctx.user, 'passwords.create')) return res.status(403).json({ success: false, error: 'Your role cannot create credentials' });
      if (!rateLimit(`cset-write:${ctx.me}`, 60, 10 * 60 * 1000)) return res.status(429).json({ success: false, error: 'Too many changes. Try again shortly.' });
      const name = clip(req.body?.name, 200);
      if (!name) return res.status(400).json({ success: false, error: 'Give the set a name' });
      const c = cleanFields(req.body?.fields);
      if (c.error) return res.status(400).json({ success: false, error: c.error });
      const t = now();
      const row = await ctx.admin.datastore().table(SETS).insertRow({
        name, description: clip(req.body?.description, 255), owner_id: ctx.me, fields: c.stored,
        field_count: c.field_count, secret_count: c.secret_count, created_time: t, updated_time: t, updated_by: ctx.me,
      });
      logActivity(ctx.catalystApp, {
        action: 'Credential set created', user_id: ctx.me, user_email: ctx.user.email_id, password_id: String(row.ROWID),
        details: `Created credential set "${name}" (${c.field_count} field${c.field_count === 1 ? '' : 's'})`,
      });
      res.json({ success: true, data: summary(row, { is_owner: true, share_count: 0 }) });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.get('/api/credential-sets/:id', async (req, res) => {
    try {
      const ctx = await ctxOf(req, res);
      if (!ctx) return;
      const a = await access(ctx, res, req.params.id, 'view');
      if (!a) return;
      const unseen = a.shares.filter(s => s.share_type === 'user' && s.is_viewed !== 'true').map(s => ({ ROWID: String(s.ROWID), is_viewed: 'true' }));
      if (unseen.length) ctx.admin.datastore().table(SHARES).updateRows(unseen).catch(() => {});
      const { byId } = await userMap(ctx.catalystApp);
      const nameOf = (id) => (byId[String(id)] ? displayName(byId[String(id)]) : 'Unknown user');
      res.json({
        success: true,
        data: {
          ...summary(a.set), is_owner: a.isOwner, permissions: [...a.perms],
          owner_name: nameOf(a.set.owner_id), updated_by_name: nameOf(a.set.updated_by || a.set.owner_id),
          fields: publicFields(readFields(a.set)),
        },
      });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.put('/api/credential-sets/:id', async (req, res) => {
    try {
      const ctx = await ctxOf(req, res);
      if (!ctx) return;
      const a = await access(ctx, res, req.params.id, 'edit');
      if (!a) return;
      if (!rateLimit(`cset-write:${ctx.me}`, 60, 10 * 60 * 1000)) return res.status(429).json({ success: false, error: 'Too many changes. Try again shortly.' });
      const name = clip(req.body?.name, 200);
      if (!name) return res.status(400).json({ success: false, error: 'Give the set a name' });
      const c = cleanFields(req.body?.fields, readFields(a.set));
      if (c.error) return res.status(400).json({ success: false, error: c.error });
      await ctx.admin.datastore().table(SETS).updateRow({
        ROWID: String(a.set.ROWID), name, description: clip(req.body?.description, 255), fields: c.stored,
        field_count: c.field_count, secret_count: c.secret_count, updated_time: now(), updated_by: ctx.me,
      });
      logActivity(ctx.catalystApp, {
        action: 'Credential set updated', user_id: ctx.me, user_email: ctx.user.email_id, password_id: String(a.set.ROWID),
        details: `Updated credential set "${name}"`,
      });
      // Tell the owner when a sharee changes their set.
      const notify_to = a.isOwner ? [] : await notify(ctx.catalystApp, {
        event_type: 'set_updated', ref_id: String(a.set.ROWID), ref_name: name, actor_id: ctx.me, actor_name: displayName(ctx.user),
        title: 'Credential set updated', details: `${displayName(ctx.user)} updated "${name}"`,
      }, [{ type: 'user', id: a.set.owner_id }]);
      res.json({ success: true, notify_to });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.delete('/api/credential-sets/:id', async (req, res) => {
    try {
      const ctx = await ctxOf(req, res);
      if (!ctx) return;
      const set = await loadSet(ctx, req.params.id);
      if (!set || String(set.owner_id) !== ctx.me) return res.status(404).json({ success: false, error: 'Credential set not found' });
      await ctx.admin.datastore().table(SETS).deleteRow(String(set.ROWID));
      await ctx.admin.zcql().executeZCQLQuery(`DELETE FROM ${SHARES} WHERE set_id = '${set.ROWID}'`).catch(e => console.log('cset share purge:', e.message));
      logActivity(ctx.catalystApp, {
        action: 'Credential set deleted', user_id: ctx.me, user_email: ctx.user.email_id, password_id: String(set.ROWID),
        details: `Deleted credential set "${set.name}"`,
      });
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // One secret field, on demand.
  app.post('/api/credential-sets/:id/fields/:fieldKey/reveal', async (req, res) => {
    try {
      const ctx = await ctxOf(req, res);
      if (!ctx) return;
      if (!rateLimit(`reveal:${ctx.me}`, 60, 60 * 1000)) return res.status(429).json({ success: false, error: 'Too many requests. Wait a minute and try again.' });
      const a = await access(ctx, res, req.params.id, 'view');
      if (!a) return;
      const f = readFields(a.set).find(x => x.id === req.params.fieldKey && x.type === 'secret');
      if (!f) return res.status(404).json({ success: false, error: 'Field not found' });
      if (!a.isOwner) {
        const copied = req.body?.purpose === 'copy';
        logActivity(ctx.catalystApp, {
          action: copied ? 'Credential set secret copied' : 'Credential set secret viewed', user_id: ctx.me, user_email: ctx.user.email_id,
          password_id: String(a.set.ROWID), details: `${displayName(ctx.user)} ${copied ? 'copied' : 'viewed'} "${f.label}" in "${a.set.name}"`,
        });
      }
      res.json({ success: true, value: f.value || '' });
    } catch (e) {
      res.status(500).json({ success: false, error: 'Could not reveal this field' });
    }
  });

  // ── sharing (owner only) ──
  app.get('/api/credential-sets/:id/shares', async (req, res) => {
    try {
      const ctx = await ctxOf(req, res);
      if (!ctx) return;
      const set = await loadSet(ctx, req.params.id);
      if (!set || String(set.owner_id) !== ctx.me) return res.status(404).json({ success: false, error: 'Credential set not found' });
      const rows = (await ctx.admin.zcql().executeZCQLQuery(`SELECT * FROM ${SHARES} WHERE set_id = '${set.ROWID}' ORDER BY ROWID DESC LIMIT 0, 300`)).map(r => u(r, SHARES));
      const { byEmail } = await userMap(ctx.catalystApp);
      const teams = await teamNames(ctx, rows.filter(s => s.share_type === 'team').map(s => s.shared_with));
      res.json({
        success: true,
        data: rows.map(s => ({
          ROWID: String(s.ROWID), share_type: s.share_type, shared_with: s.shared_with,
          label: s.share_type === 'team' ? (teams[String(s.shared_with)] || 'Team') : (byEmail[String(s.shared_with).toLowerCase()] ? displayName(byEmail[String(s.shared_with).toLowerCase()]) : s.shared_with),
          permissions: permsOf(s), expiry: s.expiry || null, is_expired: !active(s), is_viewed: s.is_viewed === 'true', created_time: s.created_time,
        })),
      });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  app.post('/api/credential-sets/:id/shares', async (req, res) => {
    try {
      const ctx = await ctxOf(req, res);
      if (!ctx) return;
      if (!can(ctx.user, 'passwords.share')) return res.status(403).json({ success: false, error: 'Your role cannot share credentials' });
      const set = await loadSet(ctx, req.params.id);
      if (!set || String(set.owner_id) !== ctx.me) return res.status(404).json({ success: false, error: 'Credential set not found' });
      const kind = req.body?.share_type;
      if (!['user', 'team'].includes(kind)) return res.status(400).json({ success: false, error: 'Choose a person or a team' });
      const target = await resolveShareTarget(ctx.catalystApp, kind, req.body?.shared_with);
      if (!target) return res.status(404).json({ success: false, error: kind === 'team' ? 'Team not found' : 'That person is not in this workspace' });
      if (target.type === 'user' && target.id === ctx.me) return res.status(400).json({ success: false, error: 'You already own this set' });
      if (target.type === 'team' && !can(ctx.user, 'teams.manage_all') && !(await isTeamMemberOf(ctx.catalystApp, ctx.me, target.id))) {
        return res.status(403).json({ success: false, error: 'You can only share with teams you belong to' });
      }
      const permissions = req.body?.permissions === 'edit' ? 'view,edit' : 'view';
      const days = parseInt(req.body?.expiry_days, 10) || 0;
      if (days < 0 || days > 365) return res.status(400).json({ success: false, error: 'Expiry must be between 1 and 365 days' });
      const expiry = days ? stamp(new Date(Date.now() + days * DAY)) : null;

      const table = ctx.admin.datastore().table(SHARES);
      const existing = await ctx.admin.zcql().executeZCQLQuery(
        `SELECT ROWID FROM ${SHARES} WHERE set_id = '${set.ROWID}' AND share_type = '${kind}' AND shared_with = '${q(target.stored)}' LIMIT 1`
      ).catch(() => []);
      const prev = existing[0] ? u(existing[0], SHARES) : null;
      if (prev) await table.updateRow({ ROWID: String(prev.ROWID), permissions, expiry, is_viewed: 'false' });
      else await table.insertRow({ set_id: String(set.ROWID), share_type: kind, shared_with: target.stored, permissions, expiry, created_by: ctx.me, created_time: now(), is_viewed: 'false' });

      logActivity(ctx.catalystApp, {
        action: 'Credential set shared', user_id: ctx.me, user_email: ctx.user.email_id, password_id: String(set.ROWID),
        details: `Shared "${set.name}" with ${target.label} (${permissions === 'view' ? 'view' : 'view & edit'}${expiry ? `, until ${expiry.slice(0, 10)}` : ''})`,
      });
      const notify_to = await notify(ctx.catalystApp, {
        event_type: 'set_shared', ref_id: String(set.ROWID), ref_name: set.name, actor_id: ctx.me, actor_name: displayName(ctx.user),
        title: target.type === 'team' ? `Credentials shared with ${target.label}` : (prev ? 'Credential access updated' : 'Credentials shared with you'),
        details: `${displayName(ctx.user)} shared "${set.name}"`,
      }, [{ type: target.type, id: target.id }]);
      res.json({ success: true, updated: !!prev, notify_to });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });
}

module.exports = { registerCredentialSets, cleanFields, publicFields, readFields };
