'use strict';

// Data Streams gateway for team chat. Runs on Node 22 because @zcatalyst/datastreams requires it;
// the main API function stays on Node 18.
//
// SECURITY: the channel is shared by every subscriber, so only content-free pings go through it
// ({t, team_id, id|uid}). Message bodies are always fetched via the authenticated REST API.

const express  = require('express');
const catalyst = require('zcatalyst-sdk-node');
const { CHANNEL } = require('./stream-config');

let DataStreamsAdmin = null, ZCAuth = null, loadError = null;
try {
  ({ DataStreams: DataStreamsAdmin } = require('@zcatalyst/datastreams')); // Node build: 'DataStreams' is the admin class (publishData, getAllChannels)
  ({ ZCAuth } = require('@zcatalyst/auth-admin'));
} catch (e) {
  loadError = e.message;
}

const app = express();
app.use(express.json({ limit: '4kb' }));

const ID_RE = /^\d{1,20}$/;
const ADMIN_ROLE = 'App Administrator';

// Admin scope: Data Streams (token pairs + publish) is not allowed with an end-user token
// ("invalid oauth scope"). The caller is authenticated and authorised separately below.
const streamsFor = (req) => new DataStreamsAdmin(new ZCAuth().init(req, { type: 'advancedio', scope: 'admin' }));

async function currentUser(req, catalystApp) {
  try { return await catalystApp.userManagement().getCurrentUser(); } catch { return null; }
}

// Membership rarely changes, and presence/ping calls are frequent: remember answers for 15s (in line
// with the chat function's short membership cache, so a removed member stops quickly) so most
// pings skip the Data Store query. Failed lookups are never cached.
const memberCache = new Map(); // `${team}:${user}` -> { ok, exp }
async function isTeamMember(catalystApp, user, teamId) {
  if (user?.role_details?.role_name === ADMIN_ROLE) return true;
  const key = `${teamId}:${user.user_id}`;
  const hit = memberCache.get(key);
  if (hit && hit.exp > Date.now()) return hit.ok;
  let failed = false;
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT ROWID FROM TeamMembers WHERE team_id = '${teamId}' AND user_id = '${user.user_id}' LIMIT 1`
  ).catch(() => { failed = true; return []; });
  const ok = rows.length > 0;
  if (failed) return ok;
  if (memberCache.size > 5000) memberCache.clear();
  memberCache.set(key, { ok, exp: Date.now() + 15 * 1000 });
  return ok;
}

// Tiny per-instance limiter, fixed one-minute windows (constant memory per user). Typing and
// presence have their own budget, so fast typing can never use up the budget of the pings that
// matter most: "new message" and "you have a notification".
const LIMITS = { chatter: 60, important: 60 };
const hits = new Map(); // `${bucket}:${user}` -> { n, reset }
const limited = (userId, bucket = 'important') => {
  const now = Date.now();
  const key = `${bucket}:${userId}`;
  let b = hits.get(key);
  if (!b || b.reset <= now) {
    if (hits.size > 5000) hits.clear();
    b = { n: 0, reset: now + 60000 };
    hits.set(key, b);
  }
  b.n += 1;
  return b.n > LIMITS[bucket];
};

// Connection details for the browser WebSocket client.
app.get('/api/chat/stream', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const catalystApp = catalyst.initialize(req);
    const user = await currentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
    if (!DataStreamsAdmin) return res.json({ success: true, enabled: false, reason: loadError || 'sdk unavailable' });

    try {
      const tokens = await streamsFor(req).getTokenPair(CHANNEL, { userId: String(user.user_id) });
      return res.json({ success: true, enabled: true, tokens });
    } catch (e) {
      console.log('getTokenPair failed:', e.message);
      // Help diagnose a wrong channel name: list what exists.
      let channels;
      try { channels = (await streamsFor(req).getAllChannels()).map(c => ({ id: c.id, name: c.name })); } catch { /* ignore */ }
      return res.json({ success: true, enabled: false, reason: e.message, configured: CHANNEL, channels });
    }
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// Notify subscribers that something changed in a team. Caller must belong to that team.
app.post('/api/ping', async (req, res) => {
  try {
    const catalystApp = catalyst.initialize(req);
    const user = await currentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
    if (!DataStreamsAdmin) return res.json({ success: false, reason: loadError || 'sdk unavailable' });

    const teamId = String(req.body?.team_id ?? '');
    const t = ['read', 'pres', 'typing'].includes(req.body?.t) ? req.body.t : 'msg';
    const id = String(req.body?.id ?? '');
    // A team id, or a one-to-one conversation key "dm-<low>-<high>" (Quick Chat).
    const dm = /^dm-(\d{1,20})-(\d{1,20})$/.exec(teamId);
    if ((!dm && !ID_RE.test(teamId)) || (id && !ID_RE.test(id))) {
      return res.status(400).json({ success: false, error: 'Invalid ping' });
    }
    if (limited(String(user.user_id), t === 'typing' || t === 'pres' ? 'chatter' : 'important')) {
      return res.status(429).json({ success: false, error: 'Slow down' });
    }
    if (dm) {
      const me = String(user.user_id);
      if (dm[1] === dm[2] || (dm[1] !== me && dm[2] !== me)) return res.status(403).json({ success: false, error: 'Not part of this conversation' });
    } else if (!(await isTeamMember(catalystApp, user, teamId))) {
      return res.status(403).json({ success: false, error: 'Not a member of this team' });
    }

    const payload = { t, team_id: teamId, uid: String(user.user_id) };
    if (id) payload.id = id;
    // presence heartbeat / sign-off, and "is typing" / "stopped typing" (content-free, no text)
    if (t === 'pres' || t === 'typing') payload.on = req.body?.on === 0 ? 0 : 1;
    await streamsFor(req).publishData(CHANNEL, JSON.stringify(payload));
    res.json({ success: true });
  } catch (e) {
    console.log('ping failed:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// "You have something new" for specific people. Content-free: just the user ids to alert; each
// recipient's browser then fetches its own notifications through the authenticated API.
app.post('/api/ping/notify', async (req, res) => {
  try {
    const catalystApp = catalyst.initialize(req);
    const user = await currentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
    if (!DataStreamsAdmin) return res.json({ success: false, reason: loadError || 'sdk unavailable' });

    const to = [...new Set((Array.isArray(req.body?.to) ? req.body.to : []).map(String).filter(id => ID_RE.test(id)))].slice(0, 50);
    if (!to.length) return res.status(400).json({ success: false, error: 'Invalid ping' });
    if (limited(String(user.user_id))) return res.status(429).json({ success: false, error: 'Slow down' });

    await streamsFor(req).publishData(CHANNEL, JSON.stringify({ t: 'notif', to, uid: String(user.user_id) }));
    res.json({ success: true });
  } catch (e) {
    console.log('notify ping failed:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = app;
