'use strict';

// Team group chat. Registered onto the main Express app (see index.js).
//
// Data Store table `TeamMessages` (see CHAT_SETUP.md):
//   team_id, sender_id, sender_name, message, message_type, file_id, file_name,
//   file_size, read_by, created_time
//
// Scalability notes
//  - Incremental reads: clients ask for `after=<lastRowId>`, so a poll returns only new rows.
//  - Reads are paged (`limit`, `before`) — never the whole history.
//  - Membership checks are cached briefly per instance to avoid a ZCQL hit per request.
//  - Read receipts are written in one bulk update and only for rows that need it.

const fs      = require('fs');
const catalyst = require('zcatalyst-sdk-node');
const { getCurrentUser, now, isAdmin, getAllUsersCached, displayName, notify, selectAll } = require('shared-utils/helpers');
const storage = require('./storage');
const streams = require('./streams');

// Attachments are stored in Stratus (storage.js, area `chat`) with the admin scope.

const DEFAULT_LIMIT = 50;
const MAX_LIMIT     = 100;
const MAX_TEXT      = 4000;
const MAX_FILE      = 10 * 1024 * 1024;
const MAX_ONCE_IMAGE = 5 * 1024 * 1024; // view-once images travel as base64 in one JSON response
const TAIL_SIZE     = 20;
const MEMBER_TTL_MS = 10 * 1000; // a removed member loses access within this window

const ID_RE = /^\d{1,20}$/;
// Conversation ids: a team ROWID, or a one-to-one key "dm-<lower user id>-<higher user id>".
const DM_RE = /^dm-(\d{1,20})-(\d{1,20})$/;
const CONV_RE = /^(\d{1,20}|dm-\d{1,20}-\d{1,20})$/;
const dmKey = (a, b) => {
  const [x, y] = [String(a), String(b)].sort((p, q) => (p.length - q.length) || (p < q ? -1 : p > q ? 1 : 0));
  return `dm-${x}-${y}`;
};
const TIME_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const unwrap = (r) => r.TeamMessages || r;

// ── message kinds ─────────────────────────────────────────────────────────────
// The TeamMessages schema is fixed (created in the console), so richer features are stored in
// the existing columns using these `message_type` values. State changes (react / pin / vote /
// delete-for-me / "viewed") are small `evt` rows that clients fold into message state; they
// ride the same incremental sync and socket ping as ordinary messages.
//   text        plain text                         message = text
//   rich        reply and/or thread message        message = {"x":text,"r":replyToId,"th":threadRootId}
//   poll        poll                               message = {"q":question,"o":[options],"m":0|1}
//   once        view-once text                     message = {"x":text}   (redacted for everyone but the sender)
//   once_image  view-once image                    message = caption, file_* columns (redacted likewise)
//   deleted     tombstone after "delete for everyone" (content + file purged)
//   evt         action event                       message = {"o":op,"t":targetId,...}
const T_EVENT = 'evt', T_RICH = 'rich', T_POLL = 'poll', T_ONCE = 'once', T_ONCE_IMG = 'once_image', T_DELETED = 'deleted';
const MAX_POLL_OPTIONS = 10, MAX_POLL_Q = 200, MAX_POLL_OPT = 100, MAX_EMOJI_LEN = 16;
const EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

const parseJson = (s) => { try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : null; } catch (e) { return null; } };

// What a given viewer may see of a stored row: view-once content is only ever sent to its sender.
function redactFor(row, me) {
  if ((row.message_type === T_ONCE || row.message_type === T_ONCE_IMG) && String(row.sender_id) !== me) {
    const { file_id, file_name, file_size, ...rest } = row; // eslint-disable-line no-unused-vars
    return { ...rest, message: '' };
  }
  return row;
}

// Allowed attachment extensions -> { type, mime }. Anything else is rejected, so HTML/SVG/JS
// can never be uploaded and later served from our origin.
const FILE_TYPES = {
  png: ['image', 'image/png'], jpg: ['image', 'image/jpeg'], jpeg: ['image', 'image/jpeg'],
  gif: ['image', 'image/gif'], webp: ['image', 'image/webp'],
  mp4: ['video', 'video/mp4'], webm: ['video', 'video/webm'], mov: ['video', 'video/quicktime'],
  mp3: ['audio', 'audio/mpeg'], wav: ['audio', 'audio/wav'], ogg: ['audio', 'audio/ogg'], m4a: ['audio', 'audio/mp4'],
  pdf: ['pdf', 'application/pdf'],
  doc: ['file', 'application/msword'],
  docx: ['file', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  xls: ['file', 'application/vnd.ms-excel'],
  xlsx: ['file', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  txt: ['file', 'text/plain'], csv: ['file', 'text/csv'], zip: ['file', 'application/zip'],
};
const INLINE_TYPES = new Set(['image', 'video', 'audio', 'pdf']);

const extOf = (name) => {
  const m = /\.([a-z0-9]{1,8})$/i.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
};

// ── membership (cached) ───────────────────────────────────────────────────────
// Message visibility follows membership history. A member sees only messages created at or after
// their TeamMembers.joined_time. Removing a member deletes the row (access ends), and re-adding
// creates a new row with a new joined_time, so earlier history is NOT restored. Rows created before
// joined_time existed have no value and keep the full history they already had. Admins who are
// not members keep read-only oversight of every team with no boundary. Enforced in every query
// below, never only in the UI.
const memberCache = new Map(); // `${team}:${user}` -> { ok, since, exp }

async function teamAccess(catalystApp, user, teamId) {
  const dm = DM_RE.exec(String(teamId));
  if (dm) {
    const me = String(user.user_id);
    const [, a, b] = dm;
    // Canonical key only, never yourself, and the other person must be a real user.
    if (a === b || (me !== a && me !== b) || dmKey(a, b) !== String(teamId)) return { ok: false, since: null };
    const peer = me === a ? b : a;
    const users = await getAllUsersCached(catalystApp).catch(() => []);
    return { ok: users.some(u => String(u.user_id) === peer), since: null, peer };
  }
  const key = `${teamId}:${user.user_id}`;
  const hit = memberCache.get(key);
  if (hit && hit.exp > Date.now()) return hit;

  // A failed lookup is answered (as "no access", except for Admins) but never cached, so a brief
  // Data Store error doesn't lock real members out for the whole cache window.
  let failed = false;
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT ROWID, joined_time FROM TeamMembers WHERE team_id = '${teamId}' AND user_id = '${user.user_id}' ORDER BY joined_time DESC LIMIT 1`
  ).catch(() => { failed = true; return []; });
  let access;
  if (rows.length) {
    const joined = String((rows[0].TeamMembers || rows[0]).joined_time || '');
    access = { ok: true, since: TIME_RE.test(joined) ? joined : null };
  } else {
    access = { ok: isAdmin(user), since: null };
  }

  if (failed) return access;
  if (memberCache.size > 5000) memberCache.clear();
  memberCache.set(key, { ...access, exp: Date.now() + MEMBER_TTL_MS });
  return access;
}


// " AND created_time <= '<before>'" for an older-page request, or ''.
const cursor2 = (beforeTime) => (beforeTime ? ` AND created_time <= '${beforeTime}'` : '');

// " AND created_time >= '<since>'" for this request's viewer, or '' when they have no boundary.
const sinceClause = (req) => (req.chatSince ? ` AND created_time >= '${req.chatSince}'` : '');

// Resolve user + team access in one place. Sends the error response itself and returns null.
async function authorize(req, res, catalystApp, teamId) {
  const user = await getCurrentUser(req, catalystApp);
  if (!user) { res.status(401).json({ success: false, error: 'Not authenticated' }); return null; }
  if (!CONV_RE.test(String(teamId))) { res.status(400).json({ success: false, error: 'Invalid conversation' }); return null; }
  const access = await teamAccess(catalystApp, user, teamId);
  if (!access.ok) {
    res.status(403).json({ success: false, error: DM_RE.test(String(teamId)) ? 'You are not part of this conversation' : 'Not a member of this team' });
    return null;
  }
  req.chatSince = access.since;
  return user;
}

// Turn Catalyst's vague "Invalid input value for column" into something actionable by
// comparing what we insert against the table's real columns.
async function insertMessage(catalystApp, fields) {
  const table = catalystApp.datastore().table('TeamMessages');
  try {
    return await table.insertRow(fields);
  } catch (e) {
    if (/column/i.test(String(e.message))) {
      try {
        const cols = await table.getAllColumns();
        const have = new Set(cols.map(c => c.column_name));
        const missing = Object.keys(fields).filter(k => !have.has(k));
        if (missing.length) {
          throw new Error(`TeamMessages table is missing column(s): ${missing.join(', ')}`);
        }
      } catch (inner) {
        if (/missing column/.test(inner.message)) throw inner;
      }
    }
    throw e;
  }
}

// File Store calls run with the app's own (admin) scope: lower-privilege roles (e.g. App User) have no
// File Store permission of their own, and every route here already authorises team membership first.
const fileApp = (req) => catalyst.initialize(req, { scope: 'admin' });

const senderName = (u) => `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.email_id || 'User';

// @mentions in team chats. The client sends the ids it resolved from "@Name" (`mentions`) and/or
// `mention_all` for @all / @everyone; the server only notifies people who are members of this team
// right now, never the sender, and never in direct messages. Returns the user ids to alert live.
// view-once reveals in progress on this instance (`${messageId}:${userId}`), so a double click or a
// retried request can't race itself
const revealLocks = new Set();

const MAX_MENTIONS = 50;
async function notifyMentions(req, teamId, user, text, body) {
  if (DM_RE.test(teamId)) return [];
  const all = body?.mention_all === true;
  const ids = Array.isArray(body?.mentions)
    ? [...new Set(body.mentions.map(String).filter(id => ID_RE.test(id)))].slice(0, MAX_MENTIONS)
    : [];
  if (!all && !ids.length) return [];

  const admin = catalyst.initialize(req, { scope: 'admin' }); // notifications are system writes
  const zcql = admin.zcql();
  const rows = await zcql.executeZCQLQuery(`SELECT user_id FROM TeamMembers WHERE team_id = '${teamId}'`).catch(() => []);
  const members = new Set(rows.map(r => String((r.TeamMembers || r).user_id)));
  const me = String(user.user_id);
  if (!members.has(me) && !isAdmin(user)) return [];
  const targets = all ? [] : ids.filter(id => members.has(id) && id !== me);
  if (!all && !targets.length) return [];

  const teamRows = await zcql.executeZCQLQuery(`SELECT name FROM Teams WHERE ROWID = ${teamId}`).catch(() => []);
  const teamName = teamRows[0] ? ((teamRows[0].Teams || teamRows[0]).name || 'your team') : 'your team';
  const actor = senderName(user);
  const preview = text.length > 140 ? `${text.slice(0, 137)}…` : text;
  const base = {
    event_type: all ? 'chat_mention_all' : 'chat_mention',
    ref_id: String(teamId), ref_name: teamName, actor_id: me, actor_name: actor,
    title: all ? `${actor} mentioned everyone in ${teamName}` : `${actor} mentioned you in ${teamName}`,
    details: preview,
  };
  // The member list is already loaded, so @all reuses it instead of expanding the team again.
  // notify() writes every row in one bulk insert and skips the actor.
  const recipients = all ? [...members].filter(id => id !== me) : targets;
  return notify(admin, base, recipients.map(id => ({ type: 'user', id })));
}

async function getTarget(catalystApp, teamId, mid, since = null) {
  if (!ID_RE.test(String(mid))) return null;
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM TeamMessages WHERE ROWID = ${mid} AND team_id = '${teamId}' LIMIT 1`);
  const row = rows.length ? unwrap(rows[0]) : null;
  // A message from before the viewer joined does not exist as far as they are concerned.
  if (row && since && String(row.created_time) < since) return null;
  return row;
}

const insertEvent = (catalystApp, user, teamId, payload) => insertMessage(catalystApp, {
  team_id: String(teamId),
  sender_id: String(user.user_id),
  sender_name: senderName(user),
  message: JSON.stringify(payload),
  message_type: T_EVENT,
  read_by: String(user.user_id),
  created_time: now(),
});

const ping = (catalystApp, teamId, row) =>
  streams.publishPing(catalystApp, { t: 'msg', team_id: String(teamId), id: String(row.ROWID) });

// ── routes ────────────────────────────────────────────────────────────────────
// One-line preview of a stored message for the conversation list.
function preview(r) {
  const t = r.message_type;
  if (t === T_ONCE || t === T_ONCE_IMG) return 'View-once message';
  if (t === T_DELETED) return 'Message deleted';
  if (t === T_POLL) return `Poll: ${parseJson(r.message)?.q || ''}`.trim();
  if (t === T_RICH) return String(parseJson(r.message)?.x || '').slice(0, 120);
  if (['image', 'video', 'audio', 'pdf', 'file'].includes(t)) return `Attachment: ${r.file_name || t}`;
  return String(r.message || '').slice(0, 120);
}

module.exports = function registerChatRoutes(app) {

  // Quick Chat sidebar: my team conversations and my one-to-one conversations, each with its last
  // message and an unread count. Three ZCQL reads regardless of how many conversations exist
  // (memberships, recent team messages, recent direct messages). Counts cover the most recent
  // 300 messages of each kind, which is plenty for an unread badge.
  app.get('/api/chat/conversations', async (req, res) => {
    try {
      const catalystApp = catalyst.initialize(req);
      const user = await getCurrentUser(req, catalystApp);
      if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
      const me = String(user.user_id);
      const zcql = catalystApp.zcql();

      const memberRows = await zcql.executeZCQLQuery(`SELECT team_id, joined_time FROM TeamMembers WHERE user_id = '${me}'`).catch(() => []);
      const since = {};
      memberRows.forEach(r => {
        const m = r.TeamMembers || r;
        const j = String(m.joined_time || '');
        if (ID_RE.test(String(m.team_id))) since[String(m.team_id)] = TIME_RE.test(j) ? j : '';
      });
      const teamIds = Object.keys(since);
      // Batches of 200 team ids; each batch paged (up to 3 x 300 newest rows) so a busy team can't
      // crowd the others out of a single 300-row read. Event rows are never loaded here.
      const batches = [];
      for (let i = 0; i < teamIds.length; i += 200) batches.push(teamIds.slice(i, i + 200));
      const COLS = 'team_id, sender_id, sender_name, message, message_type, file_name, read_by, created_time';
      const dmQuery = (pattern) => selectAll(zcql,
        `SELECT ${COLS} FROM TeamMessages WHERE team_id LIKE '${pattern}' AND message_type != '${T_EVENT}' ORDER BY created_time DESC`, 300, 3
      ).catch(() => []);

      const [teamRows, teamMsgs, dmA, dmB, users] = await Promise.all([
        Promise.all(batches.map(b => zcql.executeZCQLQuery(`SELECT ROWID, name, is_active FROM Teams WHERE ROWID IN (${b.join(',')})`).catch(() => []))).then(p => p.flat()),
        Promise.all(batches.map(b => selectAll(zcql,
          `SELECT ${COLS} FROM TeamMessages WHERE team_id IN (${b.map(t => `'${t}'`).join(',')}) AND message_type != '${T_EVENT}' ORDER BY created_time DESC`, 300, 3
        ).catch(() => []))).then(p => p.flat().sort((x, y) => String(unwrap(y).created_time).localeCompare(String(unwrap(x).created_time)))),
        // two simple patterns instead of one OR (so the event filter applies to both)
        dmQuery(`dm-${me}-*`),
        dmQuery(`dm-*-${me}`),
        getAllUsersCached(catalystApp).catch(() => []),
      ]);
      const dmMsgs = [...dmA, ...dmB].sort((a, b) => String(unwrap(b).created_time).localeCompare(String(unwrap(a).created_time)));

      const conv = new Map(); // id -> summary
      const touch = (id, base, r) => {
        let c = conv.get(id);
        if (!c) { c = { ...base, last: null, unread: 0 }; conv.set(id, c); }
        if (!r) return;
        if (!c.last) c.last = { text: preview(r), sender_id: String(r.sender_id), sender_name: r.sender_name, type: r.message_type, created_time: r.created_time };
        const readers = String(r.read_by || '').split(',').map(x => x.trim());
        if (String(r.sender_id) !== me && !readers.includes(me) && r.message_type !== T_DELETED) c.unread += 1;
      };

      const teamName = {};
      teamRows.forEach(r => { const t = r.Teams || r; teamName[String(t.ROWID)] = { name: t.name, active: !(t.is_active === false || t.is_active === 'false') }; });
      teamIds.forEach(id => teamName[id] && touch(id, { id, kind: 'team', name: teamName[id].name, is_active: teamName[id].active }, null));
      teamMsgs.map(unwrap).forEach(r => {
        const id = String(r.team_id);
        if (!teamName[id]) return;
        if (since[id] && String(r.created_time) < since[id]) return; // before I joined
        touch(id, null, r);
      });

      const byId = {};
      users.forEach(u => { byId[String(u.user_id)] = u; });
      dmMsgs.map(unwrap).forEach(r => {
        if (r.message_type === T_EVENT) return; // reactions, edits, deletes: state changes, not messages
        const m = DM_RE.exec(String(r.team_id));
        if (!m || (m[1] !== me && m[2] !== me)) return; // LIKE is a pre-filter; this is the check
        const peerId = m[1] === me ? m[2] : m[1];
        const peer = byId[peerId];
        touch(String(r.team_id), { id: String(r.team_id), kind: 'dm', name: peer ? displayName(peer) : 'Former user', peer: { user_id: peerId, email: peer?.email_id || '' } }, r);
      });

      const conversations = [...conv.values()].sort((a, b) =>
        String(b.last?.created_time || '').localeCompare(String(a.last?.created_time || '')) || String(a.name).localeCompare(String(b.name)));

      // Everyone I can start a direct conversation with (same list the Users page shows).
      const people = users
        .filter(u => String(u.user_id) !== me && String(u.status || 'ACTIVE').toUpperCase() !== 'DISABLED')
        .map(u => ({ user_id: String(u.user_id), name: displayName(u), email: u.email_id, dm_id: dmKey(me, u.user_id) }))
        .sort((a, b) => a.name.localeCompare(b.name));

      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, conversations, people, unread_total: conversations.reduce((n, c) => n + c.unread, 0) });
    } catch (e) {
      console.log('conversations error:', e.message);
      res.status(500).json({ success: false, error: 'Could not load conversations' });
    }
  });

  // Stream connection info for the browser. { enabled:false } => client polls instead.
  app.get('/api/chat/stream', async (req, res) => {
    try {
      const catalystApp = catalyst.initialize(req);
      const user = await getCurrentUser(req, catalystApp);
      if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
      res.setHeader('Cache-Control', 'no-store');
      if (!streams.enabled()) return res.json({ success: true, enabled: false });
      const tokens = await streams.tokenPairFor(catalystApp, user.user_id);
      if (!tokens) return res.json({ success: true, enabled: false });
      res.json({ success: true, enabled: true, tokens });
    } catch (e) {
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // List messages.
  //   (none)         latest page
  //   ?before_time=<t>  older page (infinite scroll up)
  //   ?after_time=<t>   rows at/after t (stream ping / focus); also returns `tail`
  app.get('/api/teams/:conv/messages', async (req, res) => {
    try {
      const catalystApp = catalyst.initialize(req);
      const teamId = req.params.conv;
      const user = await authorize(req, res, catalystApp, teamId);
      if (!user) return;

      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || DEFAULT_LIMIT, 1), MAX_LIMIT);
      // Cursors are timestamps, NOT ROWIDs: Catalyst ROWIDs are not monotonic in insertion time,
      // so a ROWID cursor can skip messages. Both are inclusive; clients de-dupe by ROWID.
      const afterTime  = req.query.after_time  !== undefined ? String(req.query.after_time)  : null;
      const beforeTime = req.query.before_time !== undefined ? String(req.query.before_time) : null;
      if ((afterTime && !TIME_RE.test(afterTime)) || (beforeTime && !TIME_RE.test(beforeTime))) {
        return res.status(400).json({ success: false, error: 'Invalid cursor' });
      }

      const zcql = catalystApp.zcql();
      let rowsP, tailP = Promise.resolve([]);

      if (afterTime) {
        rowsP = zcql.executeZCQLQuery(
          `SELECT * FROM TeamMessages WHERE team_id = '${teamId}' AND created_time >= '${afterTime}'${sinceClause(req)} ORDER BY created_time ASC, CREATEDTIME ASC, ROWID ASC LIMIT ${limit}`);
        // Lets senders see read-ticks update without refetching history.
        tailP = zcql.executeZCQLQuery(
          `SELECT ROWID, read_by FROM TeamMessages WHERE team_id = '${teamId}' AND sender_id = '${user.user_id}' AND message_type != '${T_EVENT}' ORDER BY created_time DESC, CREATEDTIME DESC, ROWID DESC LIMIT ${TAIL_SIZE}`
        ).catch(() => []);
      } else {
        // A page holds `limit` REAL messages. Event rows (reactions, pins, edits, deletes, "seen"
        // markers) used to count against the page, so a busy chat showed only a few messages per
        // load. They are fetched separately: every event in this page's time window, i.e. created
        // at or after the page's oldest message (and before the cursor for older pages). Events
        // are always newer than their target, so together the pages cover every event.
        const cursor = beforeTime ? ` AND created_time <= '${beforeTime}'` : '';
        rowsP = zcql.executeZCQLQuery(
          `SELECT * FROM TeamMessages WHERE team_id = '${teamId}' AND message_type != '${T_EVENT}'${cursor}${sinceClause(req)} ORDER BY created_time DESC, CREATEDTIME DESC, ROWID DESC LIMIT ${limit + 1}`);
      }

      const [rawRows, rawTail] = await Promise.all([rowsP, tailP]);
      let data = rawRows.map(unwrap);
      let hasMore = false;

      if (!afterTime) {
        hasMore = data.length > limit;
        if (hasMore) data = data.slice(0, limit);
        data.reverse(); // oldest -> newest
        const oldest = data.length ? String(data[0].created_time) : null;
        if (oldest || !hasMore) {
          const from = oldest && hasMore ? ` AND created_time >= '${oldest}'` : '';
          const evRows = await selectAll(zcql,
            `SELECT * FROM TeamMessages WHERE team_id = '${teamId}' AND message_type = '${T_EVENT}'${from}${cursor2(beforeTime)}${sinceClause(req)} ORDER BY created_time ASC, CREATEDTIME ASC, ROWID ASC`,
            300, 5
          ).catch(() => []);
          data = data.concat(evRows.map(unwrap)).sort((a, b) => String(a.created_time).localeCompare(String(b.created_time)));
        }
      }

      // Per-viewer view: other people's "delete for me" events are private, and view-once
      // content never leaves the server for anyone but its sender.
      const me = String(user.user_id);
      data = data
        .filter(r => !(r.message_type === T_EVENT && String(r.sender_id) !== me && parseJson(r.message)?.o === 'delme'))
        .map(r => redactFor(r, me));

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        success: true,
        data,
        has_more: hasMore,
        tail: rawTail.map(unwrap).map(r => ({ ROWID: String(r.ROWID), read_by: r.read_by || '' })),
        stream: streams.enabled(),
      });
    } catch (e) {
      console.log('chat list error:', e.message);
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // Send a text message.
  app.post('/api/teams/:conv/messages', async (req, res) => {
    try {
      const catalystApp = catalyst.initialize(req);
      const teamId = req.params.conv;
      const user = await authorize(req, res, catalystApp, teamId);
      if (!user) return;

      const text = String(req.body?.message ?? '').trim();
      if (!text) return res.status(400).json({ success: false, error: 'Message is empty' });
      if (text.length > MAX_TEXT) {
        return res.status(400).json({ success: false, error: `Message too long (max ${MAX_TEXT} characters)` });
      }

      // Optional: quote-reply (reply_to), thread reply (thread_id) or view-once (once).
      const replyTo  = req.body?.reply_to  ? String(req.body.reply_to)  : null;
      const threadId = req.body?.thread_id ? String(req.body.thread_id) : null;
      const once     = req.body?.once === true;
      for (const ref of [replyTo, threadId].filter(Boolean)) {
        const t = await getTarget(catalystApp, teamId, ref, req.chatSince);
        if (!t || t.message_type === T_EVENT || t.message_type === T_DELETED) {
          return res.status(400).json({ success: false, error: 'The message you are replying to no longer exists' });
        }
      }
      if (once && (replyTo || threadId)) {
        return res.status(400).json({ success: false, error: 'View-once messages cannot be replies' });
      }

      let type = 'text', body = text;
      if (once) { type = T_ONCE; body = JSON.stringify({ x: text }); }
      else if (replyTo || threadId) {
        type = T_RICH;
        body = JSON.stringify({ x: text, ...(replyTo ? { r: replyTo } : {}), ...(threadId ? { th: threadId } : {}) });
      }

      const row = await insertMessage(catalystApp, {
        team_id: String(teamId),
        sender_id: String(user.user_id),
        sender_name: senderName(user),
        message: body,
        message_type: type,
        // file_* columns are omitted for text (an empty string is rejected by non-text column types)
        read_by: String(user.user_id),
        created_time: now(),
      });

      ping(catalystApp, teamId, row);
      // View-once text is private by design, so it never goes into a notification preview.
      const notify_to = once ? [] : await notifyMentions(req, teamId, user, text, req.body).catch((e) => {
        console.log('chat mention notify error:', e.message);
        return [];
      });
      res.json({ success: true, data: row, notify_to });
    } catch (e) {
      console.log('chat send error:', e.message);
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // Create a poll.
  app.post('/api/teams/:conv/polls', async (req, res) => {
    try {
      const catalystApp = catalyst.initialize(req);
      const teamId = req.params.conv;
      const user = await authorize(req, res, catalystApp, teamId);
      if (!user) return;

      const q = String(req.body?.question ?? '').trim().slice(0, MAX_POLL_Q);
      const options = (Array.isArray(req.body?.options) ? req.body.options : [])
        .map(o => String(o ?? '').trim().slice(0, MAX_POLL_OPT)).filter(Boolean);
      if (!q) return res.status(400).json({ success: false, error: 'A poll needs a question' });
      if (options.length < 2) return res.status(400).json({ success: false, error: 'A poll needs at least 2 options' });
      if (options.length > MAX_POLL_OPTIONS) {
        return res.status(400).json({ success: false, error: `A poll can have at most ${MAX_POLL_OPTIONS} options` });
      }

      const row = await insertMessage(catalystApp, {
        team_id: String(teamId),
        sender_id: String(user.user_id),
        sender_name: senderName(user),
        message: JSON.stringify({ q, o: options, m: req.body?.multi ? 1 : 0 }),
        message_type: T_POLL,
        read_by: String(user.user_id),
        created_time: now(),
      });
      ping(catalystApp, teamId, row);
      res.json({ success: true, data: row });
    } catch (e) {
      console.log('chat poll error:', e.message);
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // React / pin / unpin / vote / delete-for-me / delete-for-everyone on one message.
  app.post('/api/teams/:conv/messages/:mid/events', async (req, res) => {
    try {
      const catalystApp = catalyst.initialize(req);
      const teamId = req.params.conv;
      const user = await authorize(req, res, catalystApp, teamId);
      if (!user) return;

      const op = String(req.body?.op ?? '');
      const target = await getTarget(catalystApp, teamId, req.params.mid, req.chatSince);
      if (!target || target.message_type === T_EVENT) {
        return res.status(404).json({ success: false, error: 'Message not found' });
      }
      const isDeleted = target.message_type === T_DELETED;
      const mine = String(target.sender_id) === String(user.user_id);
      const tid = String(target.ROWID);
      let payload;

      switch (op) {
        case 'react': {
          const e = String(req.body?.e ?? '');
          if (e && (e.length > MAX_EMOJI_LEN || !EMOJI_RE.test(e))) {
            return res.status(400).json({ success: false, error: 'Invalid reaction' });
          }
          if (isDeleted) return res.status(400).json({ success: false, error: 'Message was deleted' });
          payload = { o: 'react', t: tid, e }; // e === '' removes my reaction
          break;
        }
        case 'pin':
        case 'unpin':
          if (isDeleted) return res.status(400).json({ success: false, error: 'Message was deleted' });
          payload = { o: op, t: tid };
          break;
        case 'vote': {
          const poll = target.message_type === T_POLL ? parseJson(target.message) : null;
          if (!poll) return res.status(400).json({ success: false, error: 'Not a poll' });
          const picks = [...new Set((Array.isArray(req.body?.i) ? req.body.i : []).map(Number))];
          if (picks.some(n => !Number.isInteger(n) || n < 0 || n >= poll.o.length)) {
            return res.status(400).json({ success: false, error: 'Invalid option' });
          }
          if (!poll.m && picks.length > 1) {
            return res.status(400).json({ success: false, error: 'This poll allows a single choice' });
          }
          payload = { o: 'vote', t: tid, i: picks.sort((a, b) => a - b) }; // [] clears my vote
          break;
        }
        case 'edit': {
          // Only the sender may edit, and only plain text / reply / thread messages.
          if (!mine) return res.status(403).json({ success: false, error: 'You can only edit your own messages' });
          if (isDeleted || (target.message_type !== 'text' && target.message_type !== T_RICH)) {
            return res.status(400).json({ success: false, error: 'This message cannot be edited' });
          }
          const x = String(req.body?.x ?? '').trim();
          if (!x) return res.status(400).json({ success: false, error: 'Message is empty' });
          if (x.length > MAX_TEXT) return res.status(400).json({ success: false, error: `Message too long (max ${MAX_TEXT} characters)` });
          payload = { o: 'edit', t: tid, x };
          break;
        }
        case 'delme':
          payload = { o: 'delme', t: tid };
          break;
        case 'del': {
          if (!mine && !isAdmin(user)) {
            return res.status(403).json({ success: false, error: 'You can only delete your own messages for everyone' });
          }
          if (!isDeleted) {
            const fileId = target.file_id ? String(target.file_id) : '';
            // Purge the content first so nothing readable remains, then tell the other clients.
            try {
              await catalystApp.datastore().table('TeamMessages').updateRow({ ROWID: target.ROWID, message: '', message_type: T_DELETED });
            } catch (err) {
              await catalystApp.datastore().table('TeamMessages').updateRow({ ROWID: target.ROWID, message: '​', message_type: T_DELETED });
            }
            if (fileId) {
              storage.remove(fileApp(req), 'chat', fileId)
                .catch(() => {}); // best effort; the file route also refuses deleted rows
            }
          }
          payload = { o: 'del', t: tid };
          break;
        }
        default:
          return res.status(400).json({ success: false, error: 'Unknown action' });
      }

      const row = await insertEvent(catalystApp, user, teamId, payload);
      if (op !== 'delme') ping(catalystApp, teamId, row); // delete-for-me is private to me
      res.json({ success: true, data: row });
    } catch (e) {
      console.log('chat event error:', e.message);
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // Open a view-once message. The content is released at most once per person.
  app.post('/api/teams/:conv/messages/:mid/reveal', async (req, res) => {
    try {
      const catalystApp = catalyst.initialize(req);
      const teamId = req.params.conv;
      const user = await authorize(req, res, catalystApp, teamId);
      if (!user) return;

      const target = await getTarget(catalystApp, teamId, req.params.mid, req.chatSince);
      if (!target || (target.message_type !== T_ONCE && target.message_type !== T_ONCE_IMG)) {
        return res.status(404).json({ success: false, error: 'This message is no longer available' });
      }
      const me = String(user.user_id);
      const isSender = String(target.sender_id) === me;
      const tid = String(target.ROWID);

      let event = null;
      if (!isSender) {
        const lockKey = `${tid}:${me}`;
        if (revealLocks.has(lockKey)) return res.status(409).json({ success: false, error: 'Already opening this message' });
        revealLocks.add(lockKey);
        try {
          // Exact JSON written by this route, so a LIKE on the full string is a precise match.
          const viewedQuery = `SELECT ROWID, created_time FROM TeamMessages WHERE team_id = '${teamId}' AND message_type = '${T_EVENT}' AND message LIKE '${JSON.stringify({ o: 'viewed', t: tid, u: me })}'`;
          // If the check itself fails, refuse (fail closed) rather than risk releasing a second time.
          const seen = await catalystApp.zcql().executeZCQLQuery(`${viewedQuery} LIMIT 1`).catch(() => null);
          if (seen === null) return res.status(503).json({ success: false, error: 'Could not check this message right now. Try again.' });
          if (seen.length) return res.status(410).json({ success: false, error: 'You have already viewed this message' });
          // Record first, then release, so a replayed request can never get a second copy.
          event = await insertEvent(catalystApp, user, teamId, { o: 'viewed', t: tid, u: me });
          // Two requests racing on different instances can both get this far. Re-read: only the
          // earliest "viewed" row may release the content; any other request removes its row.
          const all = (await catalystApp.zcql().executeZCQLQuery(`${viewedQuery} LIMIT 10`).catch(() => null)) || [];
          const rows = all.map(unwrap).sort((a, b) =>
            String(a.created_time).localeCompare(String(b.created_time)) || String(a.ROWID).localeCompare(String(b.ROWID)));
          if (rows.length > 1 && String(rows[0].ROWID) !== String(event.ROWID)) {
            await catalystApp.datastore().table('TeamMessages').deleteRow(event.ROWID).catch(() => {});
            return res.status(410).json({ success: false, error: 'You have already viewed this message' });
          }
          ping(catalystApp, teamId, event);
        } finally {
          revealLocks.delete(lockKey);
        }
      }

      try {
        if (target.message_type === T_ONCE) {
          return res.json({ success: true, kind: 'text', text: parseJson(target.message)?.x || '', event });
        }
        const buffer = await storage.get(fileApp(req), 'chat', String(target.file_id));
        const kind = FILE_TYPES[extOf(target.file_name)];
        res.setHeader('Cache-Control', 'no-store');
        return res.json({
          success: true, kind: 'image', caption: target.message || '', event,
          dataUrl: `data:${kind ? kind[1] : 'application/octet-stream'};base64,${buffer.toString('base64')}`,
        });
      } catch (releaseErr) {
        // The content never reached the viewer, so don't burn their single view.
        if (event) await catalystApp.datastore().table('TeamMessages').deleteRow(event.ROWID).catch(() => {});
        throw releaseErr;
      }
    } catch (e) {
      console.log('chat reveal error:', e.message);
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // Send an attachment (optional caption).
  app.post('/api/teams/:conv/messages/upload', async (req, res) => {
    const file = req.files?.file;
    try {
      const catalystApp = catalyst.initialize(req);
      const teamId = req.params.conv;
      const user = await authorize(req, res, catalystApp, teamId);
      if (!user) return;

      if (!file) return res.status(400).json({ success: false, error: 'No file uploaded' });
      if (file.size > MAX_FILE) return res.status(413).json({ success: false, error: 'File must be under 10MB' });

      const ext = extOf(file.name);
      const kind = FILE_TYPES[ext];
      if (!kind) return res.status(400).json({ success: false, error: `File type ".${ext || '?'}" is not allowed` });
      const once = String(req.body?.once) === 'true';
      if (once && kind[0] !== 'image') return res.status(400).json({ success: false, error: 'Only images can be sent as view-once' });
      if (once && file.size > MAX_ONCE_IMAGE) return res.status(413).json({ success: false, error: 'View-once images must be under 5MB' });

      // At most 10 MB, so read it whole: a buffer has a known length and no stream to leak.
      const fileId = await storage.put(fileApp(req), 'chat', fs.readFileSync(file.tempFilePath), kind[1]);

      const caption = String(req.body?.caption ?? '').trim().slice(0, MAX_TEXT);
      const row = await insertMessage(catalystApp, {
        team_id: String(teamId),
        sender_id: String(user.user_id),
        sender_name: senderName(user),
        message: caption,
        message_type: once ? T_ONCE_IMG : kind[0],
        file_id: fileId,
        file_name: String(file.name).replace(/[\r\n"\\/]/g, '_').slice(0, 200),
        file_size: String(file.size),
        read_by: String(user.user_id),
        created_time: now(),
      });

      ping(catalystApp, teamId, row);
      res.json({ success: true, data: row });
    } catch (e) {
      console.log('chat upload error:', e.message);
      res.status(500).json({ success: false, error: e.message });
    } finally {
      if (file?.tempFilePath) fs.unlink(file.tempFilePath, () => {});
    }
  });

  // Mark other people's recent messages as read by me (one bulk update).
  app.patch('/api/teams/:conv/messages/read', async (req, res) => {
    try {
      const catalystApp = catalyst.initialize(req);
      const teamId = req.params.conv;
      const user = await authorize(req, res, catalystApp, teamId);
      if (!user) return;

      const me = String(user.user_id);
      let event = null;
      const rows = await catalystApp.zcql().executeZCQLQuery(
        `SELECT ROWID, read_by, created_time FROM TeamMessages WHERE team_id = '${teamId}' AND sender_id != '${me}' AND message_type != '${T_EVENT}'${sinceClause(req)} ORDER BY created_time DESC, CREATEDTIME DESC, ROWID DESC LIMIT ${MAX_LIMIT}`
      );
      const updates = rows.map(unwrap)
        .filter(r => !String(r.read_by || '').split(',').map(s => s.trim()).includes(me))
        .map(r => ({ ROWID: r.ROWID, read_by: [r.read_by, me].filter(Boolean).join(',') }));

      if (updates.length) {
        await catalystApp.datastore().table('TeamMessages').updateRows(updates);
        // "Seen" marker: lets senders show WHEN each person read their messages. One small event row
        // per batch; clients fold it (a message is seen by me once my marker covers its created_time).
        const fresh = rows.map(unwrap).filter(r => updates.some(u => String(u.ROWID) === String(r.ROWID)));
        const newest = fresh.reduce((a, r) => (!a || String(r.created_time) > String(a.created_time) ? r : a), null);
        if (newest) {
          event = await insertEvent(catalystApp, user, teamId, { o: 'seen', t: String(newest.ROWID), ts: String(newest.created_time) }).catch(() => null);
        }
        streams.publishPing(catalystApp, { t: 'read', team_id: String(teamId), uid: me });
      }
      res.json({ success: true, marked: updates.length, event });
    } catch (e) {
      console.log('chat read error:', e.message);
      res.status(500).json({ success: false, error: e.message });
    }
  });

  // Download / preview an attachment. Authorised against the owning message's team.
  app.get('/api/teams/files/:fileId', async (req, res) => {
    try {
      const catalystApp = catalyst.initialize(req);
      const { fileId } = req.params;
      if (!ID_RE.test(fileId)) return res.status(400).json({ success: false, error: 'Invalid file' });
      const user = await getCurrentUser(req, catalystApp);
      if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

      const rows = await catalystApp.zcql().executeZCQLQuery(
        `SELECT team_id, sender_id, file_name, message_type, created_time FROM TeamMessages WHERE file_id = '${fileId}' LIMIT 1`);
      if (!rows.length) return res.status(404).json({ success: false, error: 'File not found' });
      const msg = unwrap(rows[0]);
      if (msg.message_type === T_DELETED) return res.status(404).json({ success: false, error: 'This message was deleted' });
      // View-once images are only released through /reveal (once per person), never by direct URL.
      if (msg.message_type === T_ONCE_IMG && String(msg.sender_id) !== String(user.user_id)) {
        return res.status(403).json({ success: false, error: 'View-once media can only be opened from the chat' });
      }
      const access = await teamAccess(catalystApp, user, String(msg.team_id));
      if (!access.ok) return res.status(403).json({ success: false, error: 'You do not have access to this file' });
      if (access.since && String(msg.created_time) < access.since) {
        return res.status(404).json({ success: false, error: 'File not found' });
      }

      let buffer;
      try {
        buffer = await storage.get(fileApp(req), 'chat', fileId);
      } catch (e) {
        if (e.notFound) return res.status(404).json({ success: false, error: 'File not found' });
        throw e;
      }

      const kind = FILE_TYPES[extOf(msg.file_name)];
      const inline = kind && INLINE_TYPES.has(kind[0]);
      res.setHeader('Content-Type', kind ? kind[1] : 'application/octet-stream');
      res.setHeader('Content-Disposition',
        `${inline ? 'inline' : 'attachment'}; filename="${String(msg.file_name || 'file').replace(/[^\w.\- ]/g, '_')}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('Cache-Control', 'private, max-age=3600'); // file bytes are immutable per id
      res.send(buffer);
    } catch (e) {
      console.log('chat file error:', e.message);
      res.status(500).json({ success: false, error: e.message });
    }
  });
};

module.exports.dmKey = dmKey;
