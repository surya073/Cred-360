'use strict';

const express    = require('express');
const catalyst   = require('zcatalyst-sdk-node');
// App handle for a request. `__admin` is the same app with the platform's own (admin) scope, created
// only when used. System-written data (notifications, audit log) goes through it, because ordinary
// roles (Team Lead, Employee...) have no insert permission on those tables.
const initApp = (req) => {
  const app = catalyst.initialize(req);
  let admin;
  Object.defineProperty(app, '__admin', { get: () => (admin = admin || catalyst.initialize(req, { scope: 'admin' })) });
  return app;
};

const crypto     = require('crypto');
const fs         = require('fs');
const fileUpload = require('express-fileupload');
const storage    = require('./storage');
const { encrypt, decrypt } = require('shared-utils/encryption');

const { applySecurity, isId, clip, isEmail, toUtcStamp, rateLimit } = require('shared-utils/security');

if (!process.env.ENCRYPTION_KEY || process.env.ENCRYPTION_KEY.length !== 64) {
  console.log('ENCRYPTION_KEY is missing or malformed: password encryption will fail');
}

const app = express();
applySecurity(app);
app.use(express.json({ limit: '256kb' }));
app.use(fileUpload({ useTempFiles: true, tempFileDir: '/tmp/', createParentPath: true, limits: { fileSize: 10 * 1024 * 1024 }, abortOnLimit: true }));

// Dashboard answers are cached per session for a few seconds: the page reads and decrypts every
// password the user owns, so repeated opens/refreshes within the window cost one computation.
// Any write (POST/PUT/PATCH/DELETE) handled by this instance clears the cache.
const dashCache = new Map(); // session key -> { exp, body }
const DASH_TTL_MS = 20 * 1000;
app.use((req, res, next) => {
  if (req.method !== 'GET') { dashCache.clear(); return next(); }
  if (req.path !== '/api/dashboard') return next();
  const key = require('crypto').createHash('sha1').update(`${req.headers.cookie || ''}|${req.headers.authorization || ''}`).digest('hex');
  const hit = dashCache.get(key);
  if (hit && hit.exp > Date.now()) return res.json(hit.body);
  const send = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode === 200 && body && body.success) {
      if (dashCache.size > 500) dashCache.clear();
      dashCache.set(key, { exp: Date.now() + DASH_TTL_MS, body });
    }
    return send(body);
  };
  next();
});

const { APP_URL, PROFILE_FOLDER_ID, FROM_EMAIL, ROLE_MAP, ROLE_ID_MAP, INVITE_ROLE_ID_MAP } = require('shared-utils/constants');
const emailTpl = require('shared-utils/emailTemplates');
const { sendTemplated } = emailTpl;

// Share tokens are always 64 hex chars (crypto.randomBytes(32)). Reject anything else
// before it reaches a ZCQL string.
const TOKEN_RE = /^[a-f0-9]{64}$/;

// Constant-time string compare (passphrases).
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// Tell everyone with a stake in a password about a change: its owner (when someone else acted),
// every team it is shared with and every person it is shared with directly. Returns the user ids
// to alert live.
const notifyPasswordStakeholders = async (catalystApp, actor, pwRow, event_type, title, details) => {
  try {
    const base = { event_type, ref_id: pwRow.ROWID, ref_name: pwRow.name, actor_id: actor.user_id, actor_name: displayName(actor), title, details };
    const recipients = [];
    if (pwRow.owner_id && String(pwRow.owner_id) !== String(actor.user_id)) recipients.push({ type: 'user', id: pwRow.owner_id });

    const shares = await catalystApp.zcql().executeZCQLQuery(
      `SELECT shared_with, share_type FROM PasswordShares WHERE password_id = '${pwRow.ROWID}' AND share_type IN ('user','team')`
    ).catch(() => []);
    const users = shares.some(r => (r.PasswordShares || r).share_type === 'user') ? await getAllUsersCached(catalystApp).catch(() => []) : [];
    const byEmail = {};
    users.forEach(u => { byEmail[String(u.email_id || '').toLowerCase()] = u; });
    const seen = new Set();
    shares.forEach(r => {
      const sh = r.PasswordShares || r;
      if (sh.share_type === 'team') { if (!seen.has('t' + sh.shared_with)) { seen.add('t' + sh.shared_with); recipients.push({ type: 'team', id: sh.shared_with }); } }
      else {
        const u = byEmail[String(sh.shared_with || '').toLowerCase()];
        if (u && !seen.has('u' + u.user_id)) { seen.add('u' + u.user_id); recipients.push({ type: 'user', id: u.user_id }); }
      }
    });
    return await notify(catalystApp, base, recipients);
  } catch (e) { console.log('notifyPasswordStakeholders:', e.message); return []; }
};

// getAllUsers() is a full directory fetch — memoise it per request so loops don't repeat it.
const makeUserLookup = (catalystApp) => {
  let p;
  return () => (p = p || getAllUsersCached(catalystApp).catch(() => []));
};

// Tell the person who created an external share what happened to it (fire-and-forget).
const notifyShareOwner = (catalystApp, share, event_type, title, details, refName = '') => {
  if (!share || !share.created_by) return;
  pushNotification(catalystApp, {
    event_type, recipient_type: 'user', recipient_id: share.created_by,
    ref_id: share.ROWID, ref_name: refName || share.description || '',
    actor_name: share.shared_with || 'External user', title, details,
  }).catch(() => {});
};
const { getCurrentUser, now, logActivity, checkStrength, mapBy, escapeLike, extractDomain, upsertExternalUser, isExternalUserBlocked, pushNotification, notify, displayName, getAllUsersCached, getProfileImageRowsCached, invalidateDirectory, selectAll } = require('shared-utils/helpers');
const { can, roleOf } = require('shared-utils/roles');
const { computeHealth, healthRecommendations, registerHealth } = require('./health');
const { registerPasswordHistory, recordHistory, purgeHistory } = require('./passwordHistory');
const { registerTotp, totpIdSet, purgeTotp } = require('./totp');
const { permList, shareIsActive, getUserTeamIds, getDescendantFolderIds, userCanOnPassword, userCanOnFolder, validateExternalShare, checkRateLimit, recordFailedAttempt, clearAttempts, hashPassphrase, verifyPassphrase } = require('shared-utils/permissions');

// ── Secret handling ──────────────────────────────────────────────────────────
// List endpoints never carry decrypted passwords. They return `password: null`, plus `strength`
// for the badge. The secret is released one at a time by POST /api/passwords/:id/reveal, which
// checks access and writes an audit entry. That keeps plaintext out of bulk responses, browser
// memory and any cached copy.
const withoutSecret = (p) => {
  const { password, ...rest } = p; // eslint-disable-line no-unused-vars
  return { ...rest, password: null, has_password: !!password };
};
const withStrength = (p) => ({ ...withoutSecret(p), strength: checkStrength(decrypt(p.password)) });

// Split a list into batches (bulk writes and IN (...) lists stay within Data Store limits).
const chunk = (arr, size) => {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

const PW_LIMITS = { name: 200, username: 300, password: 2000, url: 1000, notes: 5000, category: 100, web_account: 300 };

// Check (and normalise) password fields from a create/update body. Returns { error } or { fields }.
// `partial`: on update an empty password means "keep the current one".
async function readPasswordBody(catalystApp, user, body, { partial = false } = {}) {
  const name = clip(body.name, PW_LIMITS.name);
  if (!name) return { error: 'Name is required' };
  const pass = body.password == null ? '' : String(body.password);
  if (!partial && !pass) return { error: 'Password is required' };
  if (pass.length > PW_LIMITS.password) return { error: `Password is too long (max ${PW_LIMITS.password} characters)` };
  const url = clip(body.url, PW_LIMITS.url);
  if (url && !/^(https?:\/\/|[a-z0-9.-]+\.[a-z]{2,})/i.test(url)) return { error: 'URL must be a web address' };
  const folderId = body.folder_id ? String(body.folder_id) : '';
  if (folderId) {
    if (!isId(folderId)) return { error: 'Invalid folder' };
    const fRows = await catalystApp.zcql().executeZCQLQuery(`SELECT ROWID, owner_id, is_active FROM Folders WHERE ROWID = ${folderId}`).catch(() => []);
    const folder = fRows[0] ? (fRows[0].Folders || fRows[0]) : null;
    if (!folder) return { error: 'Folder not found' };
    if (!(await userCanOnFolder(catalystApp, user, folder, 'edit'))) return { error: 'You cannot add passwords to that folder', status: 403 };
  }
  const expiry = body.expiry_date ? toUtcStamp(body.expiry_date) : null;
  if (body.expiry_date && !expiry) return { error: 'Invalid expiry date' };
  const fields = {
    name,
    category:    clip(body.category, PW_LIMITS.category) || 'General',
    username:    clip(body.username, PW_LIMITS.username),
    url,
    notes:       String(body.notes ?? '').slice(0, PW_LIMITS.notes),
    folder_id:   folderId,
    web_account: clip(body.web_account, PW_LIMITS.web_account),
    expiry_date: expiry,
  };
  if (pass) fields.password = encrypt(pass);
  return { fields };
}

// ── AUTH ──────────────────────────────────────────────────────────────────────

app.post('/api/auth/reset-password', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    await catalystApp.userManagement().resetPassword(user.email_id, {
      platform_type: 'web',
      redirect_url:  APP_URL,
    });
    res.json({ success: true, message: 'Password reset email sent' });
  } catch(e) {
    console.log('Reset password error:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// ── USER INFO ─────────────────────────────────────────────────────────────────

app.get('/api/userinfo', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    user.role_details = {
      ...user.role_details,
      role_name: ROLE_MAP[user.role_details?.role_name] || 'Employee',
    };
    return res.json({ success: true, user });
  } catch(e) {
    return res.status(500).json({ success: false, error: e.message });
  }
});

// ── PROFILE ───────────────────────────────────────────────────────────────────

app.put('/api/profile/update', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const { name } = req.body;
    if (!name?.trim()) return res.status(400).json({ success: false, error: 'Name is required' });

    await catalystApp.userManagement().updateUserDetails(user.user_id, {
      email_id:   user.email_id,
      first_name: name.trim(),
      last_name:  user.last_name || '',
      zaaid:      user.zaaid,
      role_id:    user.role_details?.role_id,
    });
    res.json({ success: true, message: 'Profile updated successfully' });
  } catch(e) {
    console.log('Profile update error:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// ── FILE STORE → STRATUS MIGRATION (Admin only, one-off) ─────────────────────
// Copies the old File Store folders into Stratus under the same ids. Idempotent and time-boxed:
// call it again while it answers `complete: false`.
app.post('/api/admin/storage/migrate', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
    if (roleOf(user) !== 'Admin') return res.status(403).json({ success: false, error: 'Admins only' });
    const report = await storage.migrateLegacy(catalystApp.__admin, { deadline: Date.now() + 20000 });
    logActivity(catalystApp, { action: 'Storage migrated', user_id: user.user_id, user_email: user.email_id, password_id: '', details: 'Copied File Store files to Stratus' });
    res.json({ success: true, ...report });
  } catch (e) {
    console.log('storage migrate error:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

// ── PROFILE IMAGE ─────────────────────────────────────────────────────────────

app.post('/api/profile/upload', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
    if (!req.files?.file) return res.status(400).json({ success: false, error: 'No file uploaded' });

    if (req.files.file.size > 5 * 1024 * 1024) return res.status(413).json({ success: false, error: 'Image must be 5 MB or smaller' });

    const zcql = catalystApp.zcql();

    // Stored in Stratus (storage.js, area `profile`) with the admin scope.
    const [existingResult, uploadResult] = await Promise.allSettled([
      zcql.executeZCQLQuery(`SELECT ROWID, profile_image FROM Users WHERE user_id = '${user.user_id}'`),
      storage.put(catalystApp.__admin, 'profile', fs.readFileSync(req.files.file.tempFilePath)),
    ]);

    const existingRow = existingResult.status === 'fulfilled' && existingResult.value?.length > 0
      ? (existingResult.value[0].Users || existingResult.value[0])
      : null;

    if (uploadResult.status === 'rejected') throw uploadResult.reason;
    const newFileId = String(uploadResult.value);

    const oldFileId = existingRow?.profile_image;
    const table     = catalystApp.datastore().table('Users');

    await Promise.allSettled([
      oldFileId && oldFileId !== newFileId && /^[0-9]+$/.test(String(oldFileId))
        ? storage.remove(catalystApp.__admin, 'profile', String(oldFileId)).catch(e => console.log('Old file delete failed:', e.message))
        : Promise.resolve(),
      existingRow
        ? table.updateRow({ ROWID: existingRow.ROWID, profile_image: newFileId })
        : table.insertRow({
            user_id:       user.user_id,
            email:         user.email_id,
            profile_image: newFileId,
            role:          user.role_details?.role_name || 'Employee',
            created_time:  now(),
          }),
    ]);

    invalidateDirectory(); // profile image changed
    res.json({ success: true, fileId: newFileId });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.get('/api/profile/image/:fileId', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user        = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ error: 'Not authenticated' });
    let buffer;
    try {
      buffer = await storage.get(catalystApp.__admin, 'profile', req.params.fileId);
    } catch (e) {
      if (e.notFound) return res.status(404).json({ error: 'Image not found' });
      throw e;
    }

    let contentType = 'image/jpeg';
    if (buffer[0] === 0x89 && buffer[1] === 0x50) contentType = 'image/png';
    else if (buffer[0] === 0x47 && buffer[1] === 0x49) contentType = 'image/gif';
    else if (buffer[0] === 0x52 && buffer[1] === 0x49) contentType = 'image/webp';

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.send(buffer);
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/profile/info', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const result = await catalystApp.zcql().executeZCQLQuery(
      `SELECT profile_image FROM Users WHERE user_id = '${user.user_id}'`
    );
    const profileImage = result?.length > 0
      ? ((result[0].Users || result[0]).profile_image || null)
      : null;

    res.json({ success: true, profileImage });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ── DASHBOARD ─────────────────────────────────────────────────────────────────

// ── DASHBOARD ─────────────────────────────────────────────────────────────────

app.get('/api/dashboard', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const zcql     = catalystApp.zcql();
    const userRole = ROLE_MAP[user.role_details?.role_name] || 'Employee';
    const isAdmin  = userRole === 'Admin';

    const [pwRows, shareRows, teamRows, folderRows, allUsers] = await Promise.allSettled([
      selectAll(zcql, `SELECT * FROM Passwords WHERE owner_id = '${user.user_id}' ORDER BY ROWID`),
      // Only the columns the dashboard aggregates on; paged so >300 rows are never silently dropped.
      selectAll(zcql, isAdmin
        ? `SELECT ROWID, share_type, shared_with, expiry FROM PasswordShares ORDER BY ROWID`
        : `SELECT ROWID, share_type, shared_with, expiry FROM PasswordShares WHERE created_by = '${user.user_id}' ORDER BY ROWID`),
      selectAll(zcql, `SELECT ROWID, name FROM Teams ORDER BY ROWID`),
      selectAll(zcql, isAdmin
        ? `SELECT ROWID FROM Folders ORDER BY ROWID`
        : `SELECT ROWID FROM Folders WHERE owner_id = '${user.user_id}' ORDER BY ROWID`),
      getAllUsersCached(catalystApp),
    ]);

    const allPasswords = pwRows.status     === 'fulfilled' ? pwRows.value.map(r => r.Passwords || r)        : [];
    const shares       = shareRows.status  === 'fulfilled' ? shareRows.value.map(r => r.PasswordShares || r) : [];
    const allTeams     = teamRows.status   === 'fulfilled' ? teamRows.value.map(r => r.Teams || r)           : [];
    const totalFolders = folderRows.status === 'fulfilled' ? folderRows.value.length                         : 0;
    const totalUsers   = allUsers.status   === 'fulfilled' ? allUsers.value.length                           : 0;

    const now2            = new Date();
    const sharedPasswords = shares.length;
    const expiredShares   = shares.filter(s => s.expiry && new Date(s.expiry) < now2).length;

    const monthBuckets = new Map();
    const monthLabels  = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date();
      d.setMonth(d.getMonth() - i);
      const key   = `${d.getFullYear()}-${d.getMonth()}`;
      const label = d.toLocaleString('default', { month: 'short' });
      monthLabels.push({ key, label });
      monthBuckets.set(key, 0);
    }
    allPasswords.forEach(p => {
      if (!p.created_time) return;
      const d   = new Date(p.created_time.replace(' ', 'T') + 'Z');
      const key = `${d.getFullYear()}-${d.getMonth()}`;
      if (monthBuckets.has(key)) monthBuckets.set(key, monthBuckets.get(key) + 1);
    });
    const monthlyData = monthLabels.map(({ key, label }) => ({
      name: label, Passwords: monthBuckets.get(key),
    }));

    const shareCounts     = { team: 0, user: 0, external: 0, folder: 0, other: 0 };
    const teamShareCounts = {};
    shares.forEach(s => {
      // external_folder shares go to external recipients, so they count as External.
      const type = s.share_type === 'external_folder' ? 'external' : s.share_type;
      if (type in shareCounts) shareCounts[type]++;
      else shareCounts.other++;
      if (s.share_type === 'team') {
        teamShareCounts[s.shared_with] = (teamShareCounts[s.shared_with] || 0) + 1;
      }
    });
    const shareTypeData = [
      { name: 'Team shares',     value: shareCounts.team     },
      { name: 'User shares',     value: shareCounts.user     },
      { name: 'External shares', value: shareCounts.external },
      { name: 'Folder shares',   value: shareCounts.folder   },
      ...(shareCounts.other ? [{ name: 'Other shares', value: shareCounts.other }] : []),
    ];

    const recentPasswords = [...allPasswords]
      .sort((a, b) => {
        const da = new Date((a.created_time || '').replace(' ', 'T') + 'Z');
        const db = new Date((b.created_time || '').replace(' ', 'T') + 'Z');
        return db - da;
      })
      .slice(0, 6);

    // Same calculation as GET /api/passwords/health, so the dashboard and the Health page agree.
    const health = computeHealth(allPasswords);
    const strengthById = new Map(health.items.map(i => [i.id, i.strength || 'weak']));

    let visibleTeams = allTeams;
    if (!isAdmin) {
      const memberRows = await zcql.executeZCQLQuery(
        `SELECT team_id FROM TeamMembers WHERE user_id = '${user.user_id}'`
      ).catch(() => []);
      const myTeamIds = new Set(memberRows.map(r => String((r.TeamMembers || r).team_id)));
      visibleTeams = allTeams.filter(t => myTeamIds.has(String(t.ROWID)));
    }

    const teamData = visibleTeams
      .map(team => ({ name: team.name || 'Unknown', count: teamShareCounts[String(team.ROWID)] || 0 }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    // ── Security posture recommendations ──
    const recommendations = healthRecommendations(health);
    if (expiredShares > 0) {
      recommendations.push({
        id: 'expired-shares', severity: 'medium',
        text: `${expiredShares} expired share${expiredShares > 1 ? 's' : ''} still active`,
        action: 'Revoke expired shares', link: '/shares?filter=expired',
      });
    }
    const SEV_ORDER = { high: 0, medium: 1, low: 2 };
    recommendations.sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity]);

    // ── Month-over-month password delta ──
    const thisMonth = monthlyData[monthlyData.length - 1]?.Passwords || 0;
    const lastMonth  = monthlyData[monthlyData.length - 2]?.Passwords || 0;
    const passwordDelta = lastMonth === 0
      ? (thisMonth > 0 ? 100 : 0)
      : Math.round(((thisMonth - lastMonth) / lastMonth) * 100);

    res.json({
      success: true,
      isAdmin,
      stats: {
        totalPasswords: allPasswords.length,
        sharedPasswords,
        expiredShares,
        totalTeams: visibleTeams.length,
        totalFolders,
        totalUsers,
        passwordDelta,
      },
      recentPasswords: recentPasswords.map(p => ({ ...withoutSecret(p), strength: strengthById.get(String(p.ROWID)) })),
      monthlyData,
      shareTypeData,
      healthData: { score: health.score, ...health.counts, at_risk: health.at_risk, total: health.total },
      teamData,
      recommendations,
    });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ── CATEGORIES ────────────────────────────────────────────────────────────────

app.get('/api/categories', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const userRole = ROLE_MAP[user.role_details?.role_name] || 'Employee';

    // Non-admins only ever see their own categories, so only those are read. Paged past 300 rows.
    const isAdminRole = userRole === 'Admin';
    const [rows, allUsers] = await Promise.all([
      selectAll(catalystApp.zcql(),
        `SELECT ROWID, name, color, icon, created_time, created_by FROM Categories${isAdminRole ? '' : ` WHERE created_by = '${user.user_id}'`} ORDER BY name ASC`
      ),
      getAllUsersCached(catalystApp).catch(() => []),
    ]);

    const userMap = {};
    allUsers.forEach(u => {
      userMap[String(u.user_id)] = `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.email_id;
    });

    let categories = rows.map(r => r.Categories || r);

    if (userRole !== 'Admin') {
      categories = categories.filter(c => String(c.created_by) === String(user.user_id));
    }

    const data = categories.map(c => ({
      ...c,
      created_by_name: userMap[String(c.created_by)] || 'Unknown',
    }));

    res.json({ success: true, data });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/categories', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const { name, color, icon } = req.body;
    if (!name?.trim()) return res.status(400).json({ success: false, error: 'Category name is required' });

    try {
      const row = await catalystApp.datastore().table('Categories').insertRow({
        name:         clip(name, 60),
        color:        /^#[0-9a-f]{3,8}$/i.test(String(color || '')) ? color : '#7c3aed',
        icon:         clip(icon, 40) || 'tag',
        created_by:   user.user_id,
        created_time: now(),
      });
      logActivity(catalystApp, {
        action: 'Category created', user_id: user.user_id, user_email: user.email_id,
        password_id: '', details: `Created category: ${name.trim()}`,
      });
      return res.json({ success: true, data: row });
    } catch (insertErr) {
      if (insertErr.message?.toLowerCase().includes('duplicate') ||
          insertErr.message?.toLowerCase().includes('unique')) {
        return res.status(409).json({ success: false, error: 'Category already exists' });
      }
      throw insertErr;
    }
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.put('/api/categories/:id', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const { name, color, icon } = req.body;
    if (!name?.trim()) return res.status(400).json({ success: false, error: 'Category name is required' });

    const catRows = await catalystApp.zcql().executeZCQLQuery(`SELECT ROWID, created_by FROM Categories WHERE ROWID = ${req.params.id}`).catch(() => []);
    const cat = catRows[0] ? (catRows[0].Categories || catRows[0]) : null;
    if (!cat) return res.status(404).json({ success: false, error: 'Category not found' });
    if (String(cat.created_by) !== String(user.user_id) && roleOf(user) !== 'Admin') {
      return res.status(403).json({ success: false, error: 'You can only change categories you created' });
    }

    const row = await catalystApp.datastore().table('Categories').updateRow({
      ROWID: req.params.id,
      name:  clip(name, 60),
      color: /^#[0-9a-f]{3,8}$/i.test(String(color || '')) ? color : '#7c3aed',
      icon:  clip(icon, 40) || 'tag',
    });
    res.json({ success: true, data: row });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.delete('/api/categories/:id', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const catRows = await catalystApp.zcql().executeZCQLQuery(`SELECT ROWID, created_by FROM Categories WHERE ROWID = ${req.params.id}`).catch(() => []);
    const cat = catRows[0] ? (catRows[0].Categories || catRows[0]) : null;
    if (!cat) return res.status(404).json({ success: false, error: 'Category not found' });
    if (String(cat.created_by) !== String(user.user_id) && roleOf(user) !== 'Admin') {
      return res.status(403).json({ success: false, error: 'You can only change categories you created' });
    }

    const zcql = catalystApp.zcql();
    const inUse = await zcql.executeZCQLQuery(
      `SELECT ROWID FROM Passwords WHERE category = '${req.params.id}' LIMIT 1`
    ).catch(() => []);

    if (inUse.length > 0) {
      return res.status(409).json({
        success: false,
        error: 'Category is in use by passwords. Reassign them first.',
      });
    }

    await catalystApp.datastore().table('Categories').deleteRow(req.params.id);

    logActivity(catalystApp, {
      action: 'Category deleted', user_id: user.user_id, user_email: user.email_id,
      password_id: '', details: `Deleted category ID: ${req.params.id}`,
    });

    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ── PASSWORDS ─────────────────────────────────────────────────────────────────

registerHealth(app, { initApp, getCurrentUser });
registerPasswordHistory(app, { initApp, getCurrentUser, notifyPasswordStakeholders });
registerTotp(app, { initApp, getCurrentUser });

app.get('/api/passwords', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    // paged: a vault with more than 300 passwords would otherwise be cut off silently
    const rows = await selectAll(catalystApp.zcql(),
      `SELECT * FROM Passwords WHERE owner_id = '${user.user_id}' ORDER BY ROWID DESC`
    );
    const withTotp = await totpIdSet(catalystApp, { ownerId: user.user_id });
    const data = rows.map(r => r.Passwords || r).map(withStrength).map(p => ({ ...p, has_totp: withTotp.has(String(p.ROWID)) }));
    res.json({ success: true, data });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/passwords', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    if (!can(user, 'passwords.create')) return res.status(403).json({ success: false, error: 'Your role cannot create passwords' });

    const { fields, error, status } = await readPasswordBody(catalystApp, user, req.body || {});
    if (error) return res.status(status || 400).json({ success: false, error });

    const row = await catalystApp.datastore().table('Passwords').insertRow({
      ...fields,
      owner_id:     user.user_id,
      created_time: now(),
      ...(fields.password ? { password_changed_time: now() } : {}),
    });

    logActivity(catalystApp, {
      action: 'Password created', user_id: user.user_id, user_email: user.email_id,
      password_id: String(row.ROWID), details: `Created password: ${fields.name}`,
    });

    res.json({ success: true, data: withoutSecret(row) });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.put('/api/passwords/:id', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const existing = await catalystApp.zcql().executeZCQLQuery(
      `SELECT * FROM Passwords WHERE ROWID = '${req.params.id}'`
    ).catch(() => []);
    const pwRow = existing[0] ? (existing[0].Passwords || existing[0]) : null;
    if (!pwRow) return res.status(404).json({ success: false, error: 'Password not found' });

    if (!(await userCanOnPassword(catalystApp, user, pwRow, 'edit'))) {
      return res.status(403).json({ success: false, error: 'You do not have edit access to this password' });
    }

    // Empty password = keep the current one (edit forms no longer receive the secret).
    // Only the owner may move a password between folders; for anyone else the folder is left as is.
    const isOwner = String(pwRow.owner_id) === String(user.user_id);
    const body = { ...(req.body || {}) };
    if (!isOwner) body.folder_id = '';
    const { fields, error, status } = await readPasswordBody(catalystApp, user, body, { partial: true });
    if (error) return res.status(status || 400).json({ success: false, error });
    if (!isOwner) fields.folder_id = pwRow.folder_id || '';
    // Typing the same secret again is not a change.
    if (fields.password && pwRow.password && decrypt(fields.password) === decrypt(pwRow.password)) delete fields.password;
    // A new secret restarts the age clock and forgets the old breach result; the old one goes to history.
    if (fields.password) {
      Object.assign(fields, { password_changed_time: now(), breach_count: 0, breach_checked_time: '' });
      await recordHistory(catalystApp, pwRow, user, 'edit');
    }

    const row = await catalystApp.datastore().table('Passwords').updateRow({ ROWID: req.params.id, ...fields });

    logActivity(catalystApp, {
      action: 'Password updated', user_id: user.user_id, user_email: user.email_id,
      password_id: req.params.id, details: `Updated password: ${fields.name}${fields.password ? ' (secret changed)' : ''}`,
    });
    const notify_to = await notifyPasswordStakeholders(catalystApp, user, pwRow, 'password_updated', 'Password updated', `${displayName(user)} updated "${fields.name}"`);

    res.json({ success: true, data: withoutSecret(row), notify_to });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// CSV export of the caller's OWN vault: { secrets: { [ROWID]: plaintext } }. Owner-only by query,
// rate-limited, and always audited because it releases every secret at once.
app.post('/api/passwords/export', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
    if (!rateLimit(`export:${user.user_id}`, 5, 60 * 60 * 1000)) {
      return res.status(429).json({ success: false, error: 'Export limit reached. Try again later.' });
    }
    const rows = await selectAll(catalystApp.zcql(), `SELECT ROWID, password FROM Passwords WHERE owner_id = '${user.user_id}' ORDER BY ROWID`);
    const secrets = {};
    rows.map(r => r.Passwords || r).forEach(p => { secrets[p.ROWID] = decrypt(p.password); });
    logActivity(catalystApp, {
      action: 'Vault exported', user_id: user.user_id, user_email: user.email_id, password_id: '',
      details: `${displayName(user)} exported ${rows.length} password${rows.length === 1 ? '' : 's'} to CSV`,
    });
    res.json({ success: true, secrets });
  } catch (e) {
    console.log('export error:', e.message);
    res.status(500).json({ success: false, error: 'Export failed' });
  }
});

// Release one password's secret to someone allowed to view it (owner, direct/team share, folder
// share). Every release is written to the audit log; `purpose` says whether it was shown or copied.
// Remove the share rows that point at deleted items so no stale grant (or external link) survives.
// password_id holds a password id for user/team/external shares and a folder id for folder shares.
async function purgeShares(catalystApp, { passwordIds = [], folderIds = [] }) {
  const zcql = catalystApp.zcql();
  const run = async (ids, types) => {
    const clean = ids.map(String).filter(isId);
    for (let i = 0; i < clean.length; i += 50) {
      const list = clean.slice(i, i + 50).map(x => `'${x}'`).join(',');
      await zcql.executeZCQLQuery(`DELETE FROM PasswordShares WHERE password_id IN (${list}) AND share_type IN (${types})`)
        .catch(e => console.log('purgeShares:', e.message));
    }
  };
  await run(passwordIds, "'user','team','external'");
  await purgeHistory(catalystApp, passwordIds);
  await purgeTotp(catalystApp, passwordIds);
  await run(folderIds, "'folder','external_folder'");
}

app.post('/api/passwords/:id/reveal', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
    if (!rateLimit(`reveal:${user.user_id}`, 60, 60 * 1000)) {
      return res.status(429).json({ success: false, error: 'Too many requests. Wait a minute and try again.' });
    }

    const rows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT ROWID, name, password, owner_id, folder_id, is_active FROM Passwords WHERE ROWID = ${req.params.id}`
    ).catch(() => []);
    const pwRow = rows[0] ? (rows[0].Passwords || rows[0]) : null;
    if (!pwRow) return res.status(404).json({ success: false, error: 'Password not found' });
    if (!(await userCanOnPassword(catalystApp, user, pwRow, 'view'))) {
      return res.status(403).json({ success: false, error: 'You do not have access to this password' });
    }

    const purpose = req.body?.purpose === 'copy' ? 'copied' : 'viewed';
    if (String(pwRow.owner_id) !== String(user.user_id)) {
      // Owners looking at their own vault are not audited (too noisy); everyone else is.
      logActivity(catalystApp, {
        action: purpose === 'copied' ? 'Shared password copied' : 'Shared password viewed',
        user_id: user.user_id, user_email: user.email_id, password_id: String(pwRow.ROWID),
        details: `${displayName(user)} ${purpose} "${pwRow.name}"`,
      });
    }
    res.json({ success: true, password: decrypt(pwRow.password) });
  } catch(e) {
    console.log('reveal error:', e.message);
    res.status(500).json({ success: false, error: 'Could not reveal this password' });
  }
});

// ── FAVOURITES ───────────────────────────────────────────────────────────────
// One PasswordFavorites row (user_id, password_id, created_time) per starred password, per user.
// Reads and writes go through the admin scope (ordinary roles have no permissions on this table)
// and are always filtered to the signed-in user, so nobody can see or change someone else's stars.
const FAV_LIMIT = 200;

async function favoriteRows(catalystApp, userId) {
  const rows = await catalystApp.__admin.zcql().executeZCQLQuery(
    `SELECT ROWID, password_id FROM PasswordFavorites WHERE user_id = '${userId}' LIMIT ${FAV_LIMIT}`
  ).catch(() => []);
  return rows.map(r => r.PasswordFavorites || r);
}

// Starred passwords the user can still open (a revoked share drops out), without secrets.
app.get('/api/passwords/favorites', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const favs = await favoriteRows(catalystApp, user.user_id);
    const ids = [...new Set(favs.map(f => String(f.password_id)).filter(isId))];
    if (!ids.length) return res.json({ success: true, ids: [], data: [] });

    const rows = await catalystApp.__admin.zcql().executeZCQLQuery(
      `SELECT * FROM Passwords WHERE ROWID IN (${ids.join(',')})`
    ).catch(() => []);
    // Owned rows need no check; the rest are checked in parallel (not one after another).
    const list = rows.map(r => r.Passwords || r);
    const allowed = await Promise.all(list.map(p => (String(p.owner_id) === String(user.user_id)
      ? true
      : userCanOnPassword(catalystApp, user, p, 'view').catch(() => false))));
    const data = list.filter((p, i) => allowed[i])
      .map(p => ({ ...withStrength(p), is_owner: String(p.owner_id) === String(user.user_id) }));
    res.json({ success: true, ids: data.map(p => String(p.ROWID)), data });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// Star or unstar. Starring needs view access; unstarring is always allowed (it only touches your own row).
app.put('/api/passwords/:id/favorite', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
    const favorite = req.body?.favorite === true;
    const allMine = await favoriteRows(catalystApp, user.user_id);
    const mine = allMine.filter(f => String(f.password_id) === req.params.id);
    const table = catalystApp.__admin.datastore().table('PasswordFavorites');

    if (!favorite) {
      if (mine.length) await table.deleteRows(mine.map(f => f.ROWID));
      return res.json({ success: true, favorite: false });
    }

    const rows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT ROWID, owner_id, folder_id, is_active FROM Passwords WHERE ROWID = ${req.params.id}`
    ).catch(() => []);
    const pwRow = rows[0] ? (rows[0].Passwords || rows[0]) : null;
    if (!pwRow) return res.status(404).json({ success: false, error: 'Password not found' });
    if (!(await userCanOnPassword(catalystApp, user, pwRow, 'view'))) {
      return res.status(403).json({ success: false, error: 'You do not have access to this password' });
    }
    if (!mine.length) {
      if (allMine.length >= FAV_LIMIT) {
        return res.status(400).json({ success: false, error: `You can star up to ${FAV_LIMIT} passwords` });
      }
      await table.insertRow({ user_id: String(user.user_id), password_id: req.params.id, created_time: now() });
    }
    res.json({ success: true, favorite: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ── BREACH CHECK ─────────────────────────────────────────────────────────────
// Checks the user's own passwords against Have I Been Pwned's Pwned Passwords range API using
// k-anonymity: only the first 5 hex characters of each SHA-1 hash leave the server, the full hash
// and the password never do. Returns breach counts by password id; nothing is stored.
const HIBP_RANGE = 'https://api.pwnedpasswords.com/range/';

async function pwnedSuffixes(prefix) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(HIBP_RANGE + prefix, {
      headers: { 'Add-Padding': 'true', 'User-Agent': 'CRED360-breach-check' },
      signal: ctl.signal,
    });
    if (!r.ok) throw new Error(`HIBP ${r.status}`);
    const out = new Map();
    for (const line of (await r.text()).split('\n')) {
      const [suffix, count] = line.trim().split(':');
      const n = parseInt(count, 10);
      if (suffix && n > 0) out.set(suffix.toUpperCase(), n); // padding rows have a count of 0
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

app.post('/api/passwords/breach-check', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
    if (!rateLimit(`breach:${user.user_id}`, 5, 10 * 60 * 1000)) {
      return res.status(429).json({ success: false, error: 'Breach check was run recently. Try again in a few minutes.' });
    }

    const rows = await selectAll(catalystApp.zcql(), `SELECT ROWID, password FROM Passwords WHERE owner_id = '${user.user_id}' ORDER BY ROWID`);
    const byPrefix = new Map(); // prefix -> [{ id, suffix }]
    let checked = 0;
    for (const p of rows.map(r => r.Passwords || r)) {
      const plain = decrypt(p.password);
      if (!plain) continue;
      checked += 1;
      const hash = crypto.createHash('sha1').update(plain, 'utf8').digest('hex').toUpperCase();
      const prefix = hash.slice(0, 5);
      if (!byPrefix.has(prefix)) byPrefix.set(prefix, []);
      byPrefix.get(prefix).push({ id: String(p.ROWID), suffix: hash.slice(5) });
    }

    const breached = {};
    const prefixes = [...byPrefix.keys()];
    for (let i = 0; i < prefixes.length; i += 6) { // a few requests at a time
      const batch = prefixes.slice(i, i + 6);
      const results = await Promise.all(batch.map(pwnedSuffixes));
      batch.forEach((prefix, k) => {
        for (const { id, suffix } of byPrefix.get(prefix)) {
          const n = results[k].get(suffix);
          if (n) breached[id] = n;
        }
      });
    }

    // Keep the result on each row so the Health page can score breaches without re-checking.
    const stamp = now();
    const updates = [];
    for (const list of byPrefix.values()) for (const { id } of list) {
      updates.push({ ROWID: id, breach_count: breached[id] || 0, breach_checked_time: stamp });
    }
    const pwTable = catalystApp.datastore().table('Passwords');
    for (const part of chunk(updates, 200)) {
      await pwTable.updateRows(part).catch(e => console.log('breach-check save error:', e.message));
    }

    res.json({ success: true, checked, breached, checked_at: new Date().toISOString() });
  } catch (e) {
    console.log('breach-check error:', e.message);
    const unavailable = /HIBP|abort|fetch/i.test(e.message);
    res.status(unavailable ? 502 : 500).json({
      success: false,
      error: unavailable ? 'The breach service is not reachable right now. Try again later.' : 'Breach check failed',
    });
  }
});

app.delete('/api/passwords/:id', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const rows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT * FROM Passwords WHERE ROWID = '${req.params.id}'`
    ).catch(() => []);
    const pwRow = rows[0] ? (rows[0].Passwords || rows[0]) : null;
    if (!pwRow) return res.status(404).json({ success: false, error: 'Password not found' });

    if (!(await userCanOnPassword(catalystApp, user, pwRow, 'delete'))) {
      return res.status(403).json({ success: false, error: 'You do not have delete access to this password' });
    }

    const notify_to = await notifyPasswordStakeholders(catalystApp, user, pwRow, 'password_deleted', 'Password deleted', `${displayName(user)} deleted "${pwRow.name}"`);
    await catalystApp.datastore().table('Passwords').deleteRow(req.params.id);
    await purgeShares(catalystApp, { passwordIds: [req.params.id] });
    catalystApp.__admin.zcql().executeZCQLQuery(`DELETE FROM PasswordFavorites WHERE password_id = '${req.params.id}'`)
      .catch(e => console.log('purgeFavorites:', e.message));

    logActivity(catalystApp, {
      action: 'Password deleted', user_id: user.user_id, user_email: user.email_id,
      password_id: req.params.id, details: `Deleted password: ${pwRow.name}`,
    });

    res.json({ success: true, notify_to });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.put('/api/passwords/:id/toggle-active', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const existing = await catalystApp.zcql().executeZCQLQuery(
      `SELECT * FROM Passwords WHERE ROWID = '${req.params.id}'`
    ).catch(() => []);
    const pwRow = existing[0] ? (existing[0].Passwords || existing[0]) : null;
    if (!pwRow) return res.status(404).json({ success: false, error: 'Password not found' });

    if (String(pwRow.owner_id) !== String(user.user_id)) {
      return res.status(403).json({ success: false, error: 'Only the owner can change active status' });
    }

    const nextActive = !(pwRow.is_active === true || pwRow.is_active === 'true');

    const row = await catalystApp.datastore().table('Passwords').updateRow({
      ROWID: req.params.id, is_active: nextActive,
    });

    logActivity(catalystApp, {
      action: nextActive ? 'Password activated' : 'Password deactivated',
      user_id: user.user_id, user_email: user.email_id,
      password_id: req.params.id,
      details: `${pwRow.name} marked as ${nextActive ? 'active' : 'inactive'}`,
    });

    res.json({ success: true, data: row });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ── EXPIRING PASSWORDS ────────────────────────────────────────────────────────

app.get('/api/passwords/expiring', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const now2 = new Date();
    // Only rows expiring within the window (or already expired) are fetched; NULL expiry rows never match.
    const windowDays = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
    const cutoff = new Date(now2.getTime() + windowDays * 86_400_000)
      .toISOString().slice(0, 19).replace('T', ' ');
    const rows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT * FROM Passwords WHERE owner_id = '${user.user_id}' AND expiry_date < '${cutoff}' ORDER BY expiry_date ASC`
    );
    const expiring = rows
      .map(r => r.Passwords || r)
      .filter(p => p.expiry_date)
      .map(p => {
        const expiryDate = new Date(p.expiry_date.replace(' ', 'T') + 'Z');
        return { ...withoutSecret(p), diffDays: Math.ceil((expiryDate - now2) / 86_400_000), expiryDate: p.expiry_date };
      })
      .sort((a, b) => a.diffDays - b.diffDays);

    res.json({ success: true, data: expiring });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ── FOLDERS ───────────────────────────────────────────────────────────────────

app.get('/api/folders-with-passwords', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const zcql = catalystApp.zcql();

    const [folderRows, pwRows] = await Promise.all([
      selectAll(zcql, `SELECT * FROM Folders WHERE owner_id = '${user.user_id}' ORDER BY ROWID DESC`).catch(() => []),
      selectAll(zcql, `SELECT * FROM Passwords WHERE owner_id = '${user.user_id}' ORDER BY ROWID DESC`).catch(() => []),
    ]);

    const withTotp = await totpIdSet(catalystApp, { ownerId: user.user_id });
    res.json({
      success: true,
      folders:   folderRows.map(r => r.Folders  || r),
      passwords: pwRows.map(r    => r.Passwords || r).map(withStrength).map(p => ({ ...p, has_totp: withTotp.has(String(p.ROWID)) })),
    });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/folders', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    if (!can(user, 'folders.create')) return res.status(403).json({ success: false, error: 'Your role cannot create folders' });
    const name = clip(req.body.name, 120);
    if (!name) return res.status(400).json({ success: false, error: 'Folder name is required' });
    const parentId = req.body.parent_folder_id ? String(req.body.parent_folder_id) : '';
    if (parentId) {
      if (!isId(parentId)) return res.status(400).json({ success: false, error: 'Invalid parent folder' });
      const pRows = await catalystApp.zcql().executeZCQLQuery(`SELECT ROWID, owner_id, is_active FROM Folders WHERE ROWID = ${parentId}`).catch(() => []);
      const parent = pRows[0] ? (pRows[0].Folders || pRows[0]) : null;
      if (!parent) return res.status(404).json({ success: false, error: 'Parent folder not found' });
      if (!(await userCanOnFolder(catalystApp, user, parent, 'edit'))) {
        return res.status(403).json({ success: false, error: 'You cannot create folders there' });
      }
    }

    const row = await catalystApp.datastore().table('Folders').insertRow({
      name,
      parent_folder_id: parentId,
      owner_id:         user.user_id,
      created_time:     now(),
    });

    logActivity(catalystApp, {
      action: 'Folder created', user_id: user.user_id, user_email: user.email_id,
      password_id: String(row.ROWID), details: `Created folder: ${name}`,
    });

    res.json({ success: true, data: row });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.put('/api/folders/:id', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const folderRows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT * FROM Folders WHERE ROWID = '${req.params.id}'`
    ).catch(() => []);
    const folderRow = folderRows[0] ? (folderRows[0].Folders || folderRows[0]) : null;
    if (!folderRow) return res.status(404).json({ success: false, error: 'Folder not found' });

    if (!(await userCanOnFolder(catalystApp, user, folderRow, 'edit'))) {
      return res.status(403).json({ success: false, error: 'You do not have edit access to this folder' });
    }

    const oldName = folderRow.name;
    const newName = clip(req.body.name, 120) || oldName;

    // Moving a folder: owner only, never into itself or one of its own sub-folders.
    let parentId = folderRow.parent_folder_id || '';
    const wantParent = req.body.parent_folder_id === undefined ? parentId : String(req.body.parent_folder_id || '');
    if (wantParent !== String(parentId)) {
      if (String(folderRow.owner_id) !== String(user.user_id)) {
        return res.status(403).json({ success: false, error: 'Only the owner can move this folder' });
      }
      if (wantParent) {
        if (!isId(wantParent)) return res.status(400).json({ success: false, error: 'Invalid parent folder' });
        const subtree = await getDescendantFolderIds(catalystApp, req.params.id);
        if (subtree.has(wantParent)) return res.status(400).json({ success: false, error: 'A folder cannot be moved inside itself' });
        const pRows = await catalystApp.zcql().executeZCQLQuery(`SELECT ROWID, owner_id, is_active FROM Folders WHERE ROWID = ${wantParent}`).catch(() => []);
        const parent = pRows[0] ? (pRows[0].Folders || pRows[0]) : null;
        if (!parent || !(await userCanOnFolder(catalystApp, user, parent, 'edit'))) {
          return res.status(403).json({ success: false, error: 'You cannot move the folder there' });
        }
      }
      parentId = wantParent;
    }
    req.body.name = newName;

    const row = await catalystApp.datastore().table('Folders').updateRow({
      ROWID:            req.params.id,
      name:             newName,
      parent_folder_id: parentId,
    });

    logActivity(catalystApp, {
      action: 'Folder updated', user_id: user.user_id, user_email: user.email_id,
      password_id: req.params.id, details: `Renamed folder to: ${req.body.name}`,
    });

    if (req.body.name && req.body.name !== oldName) {
      const zcql = catalystApp.zcql();
      const shareRows = await zcql.executeZCQLQuery(
        `SELECT * FROM PasswordShares WHERE share_type = 'folder' AND password_id = '${req.params.id}'`
      ).catch(() => []);
      const activeShares = shareRows.map(r => r.PasswordShares || r).filter(s => shareIsActive(s));

      const getUsers = makeUserLookup(catalystApp);
      for (const s of activeShares) {
        const looksLikeTeamId = !String(s.shared_with).includes('@');
        let recipientId = s.shared_with;
        if (!looksLikeTeamId) {
          const allUsers = await getUsers();
          const match = allUsers.find(u => u.email_id === s.shared_with);
          recipientId = match ? match.user_id : s.shared_with;
        }
        await pushNotification(catalystApp, {
          event_type: 'folder_renamed',
          recipient_type: looksLikeTeamId ? 'team' : 'user',
          recipient_id: recipientId,
          ref_id: req.params.id, ref_name: req.body.name,
          actor_id: user.user_id,
          actor_name: `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.email_id,
          title: 'Folder renamed',
          details: `"${oldName}" was renamed to "${req.body.name}"`,
        });
      }
    }

    res.json({ success: true, data: row });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.delete('/api/folders/:id', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const ownCheckRows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT * FROM Folders WHERE ROWID = '${req.params.id}'`
    ).catch(() => []);
    const ownFolder = ownCheckRows[0] ? (ownCheckRows[0].Folders || ownCheckRows[0]) : null;
    if (!ownFolder) return res.status(404).json({ success: false, error: 'Folder not found' });

    if (!(await userCanOnFolder(catalystApp, user, ownFolder, 'delete'))) {
      return res.status(403).json({ success: false, error: 'You do not have delete access to this folder' });
    }

    const zcql   = catalystApp.zcql();
    // The folder and every sub-folder (paged per level, so wide trees are never cut off at 300).
    const idList = [...await getDescendantFolderIds(catalystApp, req.params.id)];

    // Tell everyone the folder was shared with, in one batched notify() (was one write each).
    const shareRows = await selectAll(zcql,
      `SELECT shared_with, expiry FROM PasswordShares WHERE share_type = 'folder' AND password_id = '${req.params.id}' ORDER BY ROWID`
    ).catch(() => []);
    const activeShares = shareRows.map(r => r.PasswordShares || r).filter(s => shareIsActive(s));
    let notify_to = [];
    if (activeShares.length) {
      const getUsers = makeUserLookup(catalystApp);
      const byEmail = {};
      if (activeShares.some(s => String(s.shared_with).includes('@'))) {
        (await getUsers()).forEach(u => { byEmail[String(u.email_id).toLowerCase()] = String(u.user_id); });
      }
      const recipients = activeShares.map(s => (String(s.shared_with).includes('@')
        ? { type: 'user', id: byEmail[String(s.shared_with).toLowerCase()] }
        : { type: 'team', id: String(s.shared_with) })).filter(r => r.id);
      notify_to = await notify(catalystApp, {
        event_type: 'folder_deleted', ref_id: req.params.id, ref_name: ownFolder.name,
        actor_id: user.user_id, actor_name: displayName(user),
        title: 'Folder deleted', details: `"${ownFolder.name}" was deleted`,
      }, recipients);
    }

    // Every password in the tree (id lists in batches of 200, each paged), then bulk deletes in
    // chunks of 200: one call per chunk instead of one per row, and nothing left behind past 300.
    const pwIds = (await Promise.all(chunk(idList.filter(isId), 200).map(ids =>
      selectAll(zcql, `SELECT ROWID FROM Passwords WHERE folder_id IN (${ids.join(',')}) ORDER BY ROWID`).catch(() => [])
    ))).flat().map(r => String((r.Passwords || r).ROWID));

    const pwTable     = catalystApp.datastore().table('Passwords');
    const folderTable = catalystApp.datastore().table('Folders');
    for (const ids of chunk(pwIds, 200)) await pwTable.deleteRows(ids);
    for (const ids of chunk([...idList].reverse(), 200)) await folderTable.deleteRows(ids);
    await purgeShares(catalystApp, { passwordIds: pwIds, folderIds: idList });
    // Stars on the deleted passwords go too (single-password delete already does this).
    chunk(pwIds, 200).forEach(ids => {
      catalystApp.__admin.zcql().executeZCQLQuery(`DELETE FROM PasswordFavorites WHERE password_id IN (${ids.map(id => `'${id}'`).join(',')})`)
        .catch(e => console.log('purgeFavorites:', e.message));
    });

    logActivity(catalystApp, {
      action: 'Folder deleted', user_id: user.user_id, user_email: user.email_id,
      password_id: req.params.id,
      details: `Deleted folder "${ownFolder.name}" and ${idList.length - 1} sub-folder(s) with all passwords`,
    });

    res.json({ success: true, deleted_folders: idList.length, notify_to });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.put('/api/folders/:id/toggle-active', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const existing = await catalystApp.zcql().executeZCQLQuery(
      `SELECT * FROM Folders WHERE ROWID = '${req.params.id}'`
    ).catch(() => []);
    const folderRow = existing[0] ? (existing[0].Folders || existing[0]) : null;
    if (!folderRow) return res.status(404).json({ success: false, error: 'Folder not found' });

    if (String(folderRow.owner_id) !== String(user.user_id)) {
      return res.status(403).json({ success: false, error: 'Only the owner can change active status' });
    }

    const nextActive = !(folderRow.is_active === true || folderRow.is_active === 'true');

    const row = await catalystApp.datastore().table('Folders').updateRow({
      ROWID: req.params.id, is_active: nextActive,
    });

    logActivity(catalystApp, {
      action: nextActive ? 'Folder activated' : 'Folder deactivated',
      user_id: user.user_id, user_email: user.email_id,
      password_id: req.params.id,
      details: `${folderRow.name} marked as ${nextActive ? 'active' : 'inactive'}`,
    });

    res.json({ success: true, data: row });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ── SHARES ────────────────────────────────────────────────────────────────────

// ── SHARING (internal: people and teams) ─────────────────────────────────────
const SHARE_PERMS = ['view', 'edit', 'delete'];
const PERM_LABEL  = { view: 'View', edit: 'Edit', delete: 'Delete' };
const normPerms = (raw) => {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(',');
  const set = new Set(list.map(x => String(x).trim().toLowerCase()).filter(x => SHARE_PERMS.includes(x)));
  set.add('view'); // sharing something with no access makes no sense
  return SHARE_PERMS.filter(x => set.has(x));
};
const permText = (perms) => perms.map(x => PERM_LABEL[x]).join(', ');
const expiryText = (expiry) => (expiry ? ` · expires ${String(expiry).slice(0, 10)}` : '');

// Resolve who a share is going to: a person (by e-mail) or a team (by id).
async function resolveShareTarget(catalystApp, kind, sharedWith) {
  if (kind === 'team') {
    if (!/^\d{1,20}$/.test(String(sharedWith))) return null;
    const rows = await catalystApp.zcql().executeZCQLQuery(`SELECT ROWID, name FROM Teams WHERE ROWID = ${sharedWith}`).catch(() => []);
    const t = rows[0] ? (rows[0].Teams || rows[0]) : null;
    return t ? { type: 'team', id: String(t.ROWID), label: t.name, stored: String(t.ROWID) } : null;
  }
  const email = String(sharedWith || '').trim().toLowerCase();
  if (!email) return null;
  const users = await getAllUsersCached(catalystApp).catch(() => []);
  const u = users.find(x => String(x.email_id || '').toLowerCase() === email);
  return u ? { type: 'user', id: String(u.user_id), label: displayName(u), stored: u.email_id } : null;
}

const isTeamMemberOf = async (catalystApp, userId, teamId) => (await catalystApp.zcql().executeZCQLQuery(
  `SELECT ROWID FROM TeamMembers WHERE team_id = '${teamId}' AND user_id = '${userId}' LIMIT 1`).catch(() => [])).length > 0;

// Create the share, or update it if the same recipient already has one (so re-sharing edits
// permissions/expiry instead of piling up duplicates).
async function upsertShare(catalystApp, user, { itemId, shareType, target, perms, expiry, description }) {
  const table = catalystApp.datastore().table('PasswordShares');
  const existing = await catalystApp.zcql().executeZCQLQuery(
    `SELECT ROWID FROM PasswordShares WHERE password_id = '${itemId}' AND share_type = '${shareType}' AND shared_with = '${String(target.stored).replace(/'/g, "''")}' LIMIT 1`
  ).catch(() => []);
  const fields = { permissions: perms.join(','), expiry: expiry || null, description: description || '' };
  if (existing.length) {
    const row = await table.updateRow({ ROWID: String((existing[0].PasswordShares || existing[0]).ROWID), ...fields });
    return { row, updated: true };
  }
  const row = await table.insertRow({
    password_id: String(itemId), shared_with: target.stored, share_type: shareType,
    token: '', passphrase: '', is_viewed: false, created_by: user.user_id, created_time: now(), ...fields,
  });
  return { row, updated: false };
}

app.post('/api/shares', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
    if (!can(user, 'passwords.share')) return res.status(403).json({ success: false, error: 'Your role cannot share passwords' });

    const kind = req.body.share_type;
    const passwordId = String(req.body.password_id || '');
    if (!['user', 'team'].includes(kind)) return res.status(400).json({ success: false, error: 'Choose a person or a team to share with' });
    if (!/^\d{1,20}$/.test(passwordId)) return res.status(400).json({ success: false, error: 'Invalid password' });

    const pwRows = await catalystApp.zcql().executeZCQLQuery(`SELECT ROWID, name, owner_id FROM Passwords WHERE ROWID = ${passwordId}`).catch(() => []);
    const pw = pwRows[0] ? (pwRows[0].Passwords || pwRows[0]) : null;
    if (!pw) return res.status(404).json({ success: false, error: 'Password not found' });
    const admin = roleOf(user) === 'Admin';
    if (String(pw.owner_id) !== String(user.user_id) && !admin) {
      return res.status(403).json({ success: false, error: 'Only the owner of a password can share it' });
    }

    const target = await resolveShareTarget(catalystApp, kind, req.body.shared_with);
    if (!target) return res.status(404).json({ success: false, error: kind === 'team' ? 'Team not found' : 'That person is not in this workspace' });
    if (target.type === 'user' && target.id === String(user.user_id)) return res.status(400).json({ success: false, error: 'You already have access to your own password' });
    if (target.type === 'team' && !admin && !(await isTeamMemberOf(catalystApp, user.user_id, target.id))) {
      return res.status(403).json({ success: false, error: 'You can only share with teams you belong to' });
    }

    const perms = normPerms(req.body.permissions);
    const { row, updated } = await upsertShare(catalystApp, user, { itemId: passwordId, shareType: kind, target, perms, expiry: req.body.expiry, description: req.body.description });

    const actor = displayName(user);
    const notify_to = await notify(catalystApp, {
      event_type: 'password_shared', ref_id: passwordId, ref_name: pw.name, actor_id: user.user_id, actor_name: actor,
      title: target.type === 'team' ? `Password shared with ${target.label}` : (updated ? 'Password access updated' : 'Password shared with you'),
      details: target.type === 'team'
        ? updated ? `${actor} updated the team "${target.label}"'s access to "${pw.name}" (${permText(perms)})${expiryText(req.body.expiry)}` : `${actor} shared "${pw.name}" with the team "${target.label}" (${permText(perms)})${expiryText(req.body.expiry)}`
        : updated ? `${actor} updated your access to "${pw.name}" (${permText(perms)})${expiryText(req.body.expiry)}` : `${actor} shared "${pw.name}" with you (${permText(perms)})${expiryText(req.body.expiry)}`,
    }, [{ type: target.type, id: target.id }]);

    logActivity(catalystApp, {
      action: updated ? 'Share updated' : 'Password shared', user_id: user.user_id, user_email: user.email_id,
      password_id: passwordId, details: `"${pw.name}" ${updated ? 'access updated for' : 'shared with'} ${target.label} (${permText(perms)})`,
    });

    res.json({ success: true, data: row, updated, notify_to });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.get('/api/shares/my', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const zcql = catalystApp.zcql();
    const now2 = new Date();

    const rows = await selectAll(zcql,
      `SELECT * FROM PasswordShares WHERE created_by = '${user.user_id}' ORDER BY ROWID DESC`
    );
    const shares = rows.map(r => r.PasswordShares || r);
    if (shares.length === 0) return res.json({ success: true, data: [] });

    const pwIds     = [...new Set(shares.filter(s => s.share_type !== 'folder' && s.share_type !== 'external_folder').map(s => s.password_id))];
    const folderIds = [...new Set(shares.filter(s => s.share_type === 'folder' || s.share_type === 'external_folder').map(s => s.password_id))];
    const hasTeamShares = shares.some(s =>
      s.share_type === 'team' ||
      ((s.share_type === 'folder' || s.share_type === 'external_folder') && !String(s.shared_with).includes('@'))
    );

    // Only the rows these shares point at (IN lists in batches of 200), never a whole table.
    const byIds = (table, ids) => Promise.all(chunk(ids.map(String).filter(isId), 200).map(part =>
      zcql.executeZCQLQuery(`SELECT ROWID, name${table === 'Teams' ? '' : ', is_active'} FROM ${table} WHERE ROWID IN (${part.join(',')})`).catch(() => [])
    )).then(parts => parts.flat());
    const teamIds = hasTeamShares ? [...new Set(shares
      .filter(s => s.share_type === 'team' || ((s.share_type === 'folder' || s.share_type === 'external_folder') && !String(s.shared_with).includes('@')))
      .map(s => String(s.shared_with)))] : [];
    const [allPwRows, allFolderRows, allTeamRows, allUsers] = await Promise.all([
      byIds('Passwords', pwIds),
      byIds('Folders', folderIds),
      byIds('Teams', teamIds),
      getAllUsersCached(catalystApp).catch(() => []),
    ]);

    const pwMap     = mapBy(allPwRows.map(r => r.Passwords || r),   p => p.ROWID);
    const folderMap = mapBy(allFolderRows.map(r => r.Folders || r), f => f.ROWID);
    const teamMap   = mapBy(allTeamRows.map(r => r.Teams || r),     t => t.ROWID);

    const userNameMap = {};
    allUsers.forEach(u => {
      userNameMap[u.email_id] = `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.email_id;
    });

    const result = shares.map(share => {
      const expiryDate    = share.expiry ? new Date(share.expiry.replace(' ', 'T') + 'Z') : null;
      const isFolderShare = share.share_type === 'folder' || share.share_type === 'external_folder';
      const isTeamShare   = share.share_type === 'team';

      const looksLikeId = !String(share.shared_with).includes('@');
      let sharedWithLabel = share.shared_with;

      if (isTeamShare || (isFolderShare && looksLikeId)) {
        sharedWithLabel = teamMap[String(share.shared_with)]?.name || `Team #${share.shared_with}`;
      } else if (share.share_type === 'user' || (isFolderShare && !looksLikeId)) {
        sharedWithLabel = userNameMap[share.shared_with] || share.shared_with;
      }

      const pwRow     = !isFolderShare ? pwMap[String(share.password_id)]     : null;
      const folderRow = isFolderShare  ? folderMap[String(share.password_id)] : null;
      const itemActive = isFolderShare
        ? !(folderRow?.is_active === false || folderRow?.is_active === 'false')
        : !(pwRow?.is_active === false || pwRow?.is_active === 'false');

      return {
        ROWID:              share.ROWID,
        password_id:        share.password_id,
        shared_with:        share.shared_with,
        shared_with_label:  sharedWithLabel,
        share_type:         share.share_type,
        expiry:             share.expiry,
        is_viewed:          share.is_viewed,
        description:        share.description,
        created_time:       share.created_time,
        is_expired:         expiryDate ? expiryDate < now2 : false,
        permissions:        permList(share),
        item_is_active:     itemActive,
        password_name:      !isFolderShare ? (pwRow?.name || '') : '',
        folder_name:        isFolderShare  ? (folderRow?.name || '') : '',
      };
    });

    res.json({ success: true, data: result });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// Bulk-clear the caller's OWN expired shares (never other users'). Expired shares already grant
// no access, so this is housekeeping; one audit entry records how many were removed.
app.delete('/api/shares/expired/mine', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const zcql = catalystApp.zcql();
    const rows = await selectAll(
      zcql,
      `SELECT ROWID FROM PasswordShares WHERE created_by = '${user.user_id}' AND expiry < '${now()}' ORDER BY ROWID`
    );
    const ids = rows.map(r => (r.PasswordShares || r).ROWID);

    const table = catalystApp.datastore().table('PasswordShares');
    const CHUNK = 200; // Data Store bulk-delete limit per call
    for (let i = 0; i < ids.length; i += CHUNK) {
      await table.deleteRows(ids.slice(i, i + CHUNK));
    }

    if (ids.length) {
      logActivity(catalystApp, {
        action: 'Expired shares cleared', user_id: user.user_id, user_email: user.email_id,
        password_id: '', details: `Removed ${ids.length} expired share${ids.length > 1 ? 's' : ''}`,
      });
    }
    res.json({ success: true, removed: ids.length });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.delete('/api/shares/:id/revoke', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const zcql = catalystApp.zcql();

    const rows = await zcql.executeZCQLQuery(
      `SELECT * FROM PasswordShares WHERE ROWID = ${req.params.id}`
    ).catch(() => []);
    const shareDetails = rows.length > 0 ? (rows[0].PasswordShares || rows[0]) : null;
    if (!shareDetails) return res.status(404).json({ success: false, error: 'Share not found' });

    const userRole = ROLE_MAP[user.role_details?.role_name] || 'Employee';
    if (String(shareDetails.created_by) !== String(user.user_id) && userRole !== 'Admin') {
      return res.status(403).json({ success: false, error: 'You do not have permission to revoke this share' });
    }

    const isFolderShare = shareDetails.share_type === 'folder' || shareDetails.share_type === 'external_folder';
    const [, nameRows] = await Promise.all([
      catalystApp.datastore().table('PasswordShares').deleteRow(req.params.id),
      isFolderShare
        ? zcql.executeZCQLQuery(`SELECT name FROM Folders WHERE ROWID = ${shareDetails.password_id}`).catch(() => [])
        : zcql.executeZCQLQuery(`SELECT name FROM Passwords WHERE ROWID = ${shareDetails.password_id}`).catch(() => []),
    ]);

    const itemName   = nameRows.length > 0 ? ((isFolderShare ? nameRows[0].Folders : nameRows[0].Passwords) || nameRows[0]).name : '';
    const logDetails = `Revoked ${shareDetails.share_type} share of "${itemName}" with ${shareDetails.shared_with}`;

    logActivity(catalystApp, {
      action: 'Share revoked', user_id: user.user_id, user_email: user.email_id,
      password_id: shareDetails.password_id || '', details: logDetails,
    });

    const looksLikeTeamId = !String(shareDetails.shared_with).includes('@');
    const isTeam = shareDetails.share_type === 'team' || (isFolderShare && looksLikeTeamId);

    let recipientId = shareDetails.shared_with;
    if (!isTeam) {
      const allUsers = await getAllUsersCached(catalystApp).catch(() => []);
      const match = allUsers.find(u => u.email_id === shareDetails.shared_with);
      recipientId = match ? match.user_id : shareDetails.shared_with;
    }

    const actorName = displayName(user);
    const notify_to = await notify(catalystApp, {
      event_type: isFolderShare ? 'folder_access_revoked' : 'password_access_revoked',
      ref_id: shareDetails.password_id, ref_name: itemName, actor_id: user.user_id, actor_name: actorName,
      title: isFolderShare ? 'Folder access revoked' : 'Password access revoked',
      details: `${actorName} revoked ${isTeam ? 'your team\'s' : 'your'} access to ${isFolderShare ? 'the folder ' : ''}"${itemName}"`,
    }, [{ type: isTeam ? 'team' : 'user', id: recipientId }]);

    res.json({ success: true, notify_to });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.get('/api/shares/folders/received', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const zcql = catalystApp.zcql();
    const now2 = new Date();

    const shareRows = await zcql.executeZCQLQuery(
      `SELECT * FROM PasswordShares WHERE share_type = 'folder' AND shared_with = '${user.email_id}' ORDER BY ROWID DESC`
    ).catch(() => []);

    const relevantShares = shareRows
      .map(r => r.PasswordShares || r)
      .filter(s => !s.expiry || new Date(s.expiry.replace(' ', 'T') + 'Z') >= now2);

    if (relevantShares.length === 0) return res.json({ success: true, data: [] });

    const seenFolderIds = new Set();
    const dedupedShares = relevantShares.filter(s => {
      if (seenFolderIds.has(s.password_id)) return false;
      seenFolderIds.add(s.password_id);
      return true;
    });

    const shareTable = catalystApp.datastore().table('PasswordShares');
    const toMark = dedupedShares.filter(s => s.is_viewed === false || s.is_viewed === 'false');
    if (toMark.length > 0) {
      Promise.all(toMark.map(s => shareTable.updateRow({ ROWID: s.ROWID, is_viewed: true })))
        .catch(e => console.log('mark-viewed error:', e.message));
    }

    const rootFolderIds = dedupedShares.map(s => String(s.password_id));

    const rootToDescendants = {};
    rootFolderIds.forEach(id => { rootToDescendants[id] = new Set([id]); });

    const rootFolderRows = await zcql.executeZCQLQuery(
      `SELECT ROWID, name FROM Folders WHERE ROWID IN (${rootFolderIds.join(',')})`
    ).catch(() => []);
    const folderNameMap = {};
    rootFolderRows.forEach(r => {
      const f = r.Folders || r;
      folderNameMap[String(f.ROWID)] = f.name;
    });

    let frontier = [...rootFolderIds];
    while (frontier.length > 0) {
      const childRows = await zcql.executeZCQLQuery(
        `SELECT ROWID, parent_folder_id FROM Folders WHERE parent_folder_id IN (${frontier.join(',')})`
      ).catch(() => []);

      if (childRows.length === 0) break;

      const nextFrontier = [];
      childRows.forEach(r => {
        const child = r.Folders || r;
        const childId  = String(child.ROWID);
        const parentId = String(child.parent_folder_id);

        for (const rootId of rootFolderIds) {
          if (rootToDescendants[rootId].has(parentId)) {
            rootToDescendants[rootId].add(childId);
            nextFrontier.push(childId);
            break;
          }
        }
      });

      frontier = nextFrontier;
    }

    const allDescendantIds = [...new Set(Object.values(rootToDescendants).flatMap(s => [...s]))];
    const allPwRows = await zcql.executeZCQLQuery(
      `SELECT * FROM Passwords WHERE folder_id IN (${allDescendantIds.join(',')})`
    ).catch(() => []);
    const folderPwRows = allPwRows.map(r => r.Passwords || r);
    const folderTotp = await totpIdSet(catalystApp, { ids: folderPwRows.map(p => p.ROWID) });
    const allPasswords = folderPwRows.map(p => {
      const pwInactive = p.is_active === false || p.is_active === 'false';
      return { ...withoutSecret(p), notes: pwInactive ? null : p.notes, has_totp: folderTotp.has(String(p.ROWID)) };
    });

    const rootToPasswords = {};
    rootFolderIds.forEach(id => { rootToPasswords[id] = []; });
    allPasswords.forEach(pw => {
      const folderId = String(pw.folder_id);
      for (const rootId of rootFolderIds) {
        if (rootToDescendants[rootId].has(folderId)) {
          rootToPasswords[rootId].push(pw);
          break;
        }
      }
    });

    const rootStatusRows = await zcql.executeZCQLQuery(
      `SELECT ROWID, is_active FROM Folders WHERE ROWID IN (${rootFolderIds.join(',')})`
    ).catch(() => []);
    const rootActiveMap = {};
    rootStatusRows.forEach(r => {
      const f = r.Folders || r;
      rootActiveMap[String(f.ROWID)] = !(f.is_active === false || f.is_active === 'false');
    });

    const result = dedupedShares.map(share => {
      const rootId      = String(share.password_id);
      const isActive    = rootActiveMap[rootId] !== false;
      const passwords   = isActive ? (rootToPasswords[rootId] || []) : [];
      return {
        share_id:       share.ROWID,
        folder_id:      share.password_id,
        folder_name:    folderNameMap[rootId] || 'Shared Folder',
        share_type:     share.share_type,
        shared_with:    share.shared_with,
        expiry:         share.expiry,
        permissions: isActive ? permList(share) : [],
        shared_by:      share.created_by,
        password_count: passwords.length,
        is_active:      isActive,
        passwords,
      };
    });

    res.json({ success: true, data: result });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/shares/folder', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
    if (!can(user, 'folders.share')) return res.status(403).json({ success: false, error: 'Your role cannot share folders' });

    const folderId = String(req.body.folder_id || '');
    if (!/^\d{1,20}$/.test(folderId)) return res.status(400).json({ success: false, error: 'Invalid folder' });

    const fRows = await catalystApp.zcql().executeZCQLQuery(`SELECT ROWID, name, owner_id FROM Folders WHERE ROWID = ${folderId}`).catch(() => []);
    const folder = fRows[0] ? (fRows[0].Folders || fRows[0]) : null;
    if (!folder) return res.status(404).json({ success: false, error: 'Folder not found' });
    const admin = roleOf(user) === 'Admin';
    if (String(folder.owner_id) !== String(user.user_id) && !admin) {
      return res.status(403).json({ success: false, error: 'Only the owner of a folder can share it' });
    }

    // A folder share stores the recipient as an e-mail (person) or a team id.
    const kind = req.body.share_type === 'team' || !String(req.body.shared_with || '').includes('@') ? 'team' : 'user';
    const target = await resolveShareTarget(catalystApp, kind, req.body.shared_with);
    if (!target) return res.status(404).json({ success: false, error: kind === 'team' ? 'Team not found' : 'That person is not in this workspace' });
    if (target.type === 'user' && target.id === String(user.user_id)) return res.status(400).json({ success: false, error: 'You already have access to your own folder' });
    if (target.type === 'team' && !admin && !(await isTeamMemberOf(catalystApp, user.user_id, target.id))) {
      return res.status(403).json({ success: false, error: 'You can only share with teams you belong to' });
    }

    const perms = normPerms(req.body.permissions);
    const { row, updated } = await upsertShare(catalystApp, user, { itemId: folderId, shareType: 'folder', target, perms, expiry: req.body.expiry, description: req.body.description });

    const actor = displayName(user);
    const notify_to = await notify(catalystApp, {
      event_type: 'folder_shared', ref_id: folderId, ref_name: folder.name, actor_id: user.user_id, actor_name: actor,
      title: target.type === 'team' ? `Folder shared with ${target.label}` : (updated ? 'Folder access updated' : 'Folder shared with you'),
      details: target.type === 'team'
        ? updated ? `${actor} updated the team "${target.label}"'s access to the folder "${folder.name}" (${permText(perms)})${expiryText(req.body.expiry)}` : `${actor} shared the folder "${folder.name}" with the team "${target.label}" (${permText(perms)})${expiryText(req.body.expiry)}`
        : updated ? `${actor} updated your access to the folder "${folder.name}" (${permText(perms)})${expiryText(req.body.expiry)}` : `${actor} shared the folder "${folder.name}" with you (${permText(perms)})${expiryText(req.body.expiry)}`,
    }, [{ type: target.type, id: target.id }]);

    logActivity(catalystApp, {
      action: updated ? 'Share updated' : 'Folder shared', user_id: user.user_id, user_email: user.email_id,
      password_id: folderId, details: `Folder "${folder.name}" ${updated ? 'access updated for' : 'shared with'} ${target.label} (${permText(perms)})`,
    });

    res.json({ success: true, data: row, updated, notify_to });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ── EXTERNAL SHARES ───────────────────────────────────────────────────────────

function makePassphrase() {
  return crypto.randomBytes(4).toString('hex').toUpperCase() + '-' +
         crypto.randomBytes(4).toString('hex').toUpperCase();
}

// External links always expire. No expiry (or "never") gets the default; longer requests are capped.
const EXT_DEFAULT_DAYS = 7;
const EXT_MAX_DAYS = 30;
function externalExpiry(raw) {
  const max = Date.now() + EXT_MAX_DAYS * 86_400_000;
  const stamp = toUtcStamp(raw);
  let t = stamp ? new Date(stamp.replace(' ', 'T') + 'Z').getTime() : Date.now() + EXT_DEFAULT_DAYS * 86_400_000;
  if (t <= Date.now()) return { error: 'The expiry must be in the future' };
  if (t > max) t = max;
  return { expiry: new Date(t).toISOString().slice(0, 19).replace('T', ' ') };
}

// Shared by password and folder external shares: validation, one live link per recipient and item
// (re-sharing replaces the old link and passphrase), hashed passphrase at rest, link-only e-mail.
async function createExternalShare(req, res, kind) {
  const catalystApp = initApp(req);
  const user = await getCurrentUser(req, catalystApp);
  if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
  if (!can(user, 'passwords.share_external')) return res.status(403).json({ success: false, error: 'Your role cannot share outside the workspace' });
  if (!rateLimit(`ext:${user.user_id}`, 20, 60 * 60 * 1000)) {
    return res.status(429).json({ success: false, error: 'Too many external shares in the last hour. Try again later.' });
  }

  const body = req.body || {};
  const email = String(body.client_email || '').trim().toLowerCase();
  if (!isEmail(email)) return res.status(400).json({ success: false, error: 'Enter a valid e-mail address' });
  if (email === String(user.email_id || '').toLowerCase()) return res.status(400).json({ success: false, error: 'You cannot share with yourself' });

  const itemId = String(kind === 'folder' ? body.folder_id : body.password_id || '');
  if (!isId(itemId)) return res.status(400).json({ success: false, error: kind === 'folder' ? 'Invalid folder' : 'Invalid password' });

  const zcql = catalystApp.zcql();
  const table = kind === 'folder' ? 'Folders' : 'Passwords';
  const itemRows = await zcql.executeZCQLQuery(`SELECT ROWID, name, owner_id, is_active FROM ${table} WHERE ROWID = ${itemId}`).catch(() => []);
  const item = itemRows[0] ? (itemRows[0][table] || itemRows[0]) : null;
  if (!item) return res.status(404).json({ success: false, error: kind === 'folder' ? 'Folder not found' : 'Password not found' });
  // Owner only, Admins included: an external link releases the secret outside the workspace, and
  // Admins cannot view other people's secrets either (reveal is owner/share based).
  if (String(item.owner_id) !== String(user.user_id)) {
    return res.status(403).json({ success: false, error: `Only the owner of this ${kind} can share it externally` });
  }
  if (item.is_active === false || item.is_active === 'false') {
    return res.status(400).json({ success: false, error: `This ${kind} is inactive. Activate it before sharing.` });
  }
  if (await isExternalUserBlocked(catalystApp, email)) {
    return res.status(403).json({ success: false, error: 'This recipient is blocked from receiving external shares' });
  }

  const exp = externalExpiry(body.expiry);
  if (exp.error) return res.status(400).json({ success: false, error: exp.error });

  let passphrase = body.passphrase ? String(body.passphrase) : makePassphrase();
  if (passphrase.length < 8 || passphrase.length > 128) {
    return res.status(400).json({ success: false, error: 'A custom passphrase must be 8 to 128 characters' });
  }

  let count = 0;
  if (kind === 'folder') {
    const c = await zcql.executeZCQLQuery(`SELECT ROWID FROM Passwords WHERE folder_id = '${itemId}'`).catch(() => []);
    count = c.length;
  }

  const shareType = kind === 'folder' ? 'external_folder' : 'external';
  const token = crypto.randomBytes(32).toString('hex');
  const fields = {
    token, passphrase: await hashPassphrase(passphrase), expiry: exp.expiry,
    description: clip(body.description, 500), permissions: normPerms(body.permissions).join(','), is_viewed: false,
  };
  const shareTable = catalystApp.datastore().table('PasswordShares');
  const existing = await zcql.executeZCQLQuery(
    `SELECT ROWID FROM PasswordShares WHERE password_id = '${itemId}' AND share_type = '${shareType}' AND shared_with = '${email.replace(/'/g, "''")}'`
  ).catch(() => []);
  let replaced = false;
  if (existing.length) {
    // Re-sharing: the previous link stops working the moment the new one is issued.
    await shareTable.updateRow({ ROWID: String((existing[0].PasswordShares || existing[0]).ROWID), ...fields });
    replaced = true;
    if (existing.length > 1) {
      await shareTable.deleteRows(existing.slice(1).map(r => String((r.PasswordShares || r).ROWID))).catch(() => {});
    }
  } else {
    await shareTable.insertRow({ password_id: itemId, shared_with: email, share_type: shareType, created_by: user.user_id, created_time: now(), ...fields });
  }

  const link = `${APP_URL}#/share/${token}`;
  const sharedBy = displayName(user);
  let emailError = null;
  await sendTemplated(catalystApp, email, kind === 'folder'
    ? emailTpl.externalFolderShare({ sharedBy, folderName: item.name, count, description: fields.description, link, expiry: exp.expiry })
    : emailTpl.externalPasswordShare({ sharedBy, description: fields.description, link, expiry: exp.expiry })
  ).catch(e => { console.log('External share e-mail failed:', e.message); emailError = 'The invitation e-mail could not be sent'; });

  logActivity(catalystApp, {
    action: `External ${kind === 'folder' ? 'folder ' : ''}share ${replaced ? 're-issued' : 'created'}${emailError ? ' (email failed)' : ''}`,
    user_id: user.user_id, user_email: user.email_id, password_id: itemId,
    details: `"${item.name}" shared externally with ${email} until ${exp.expiry} UTC${emailError ? ' (e-mail not delivered)' : ''}`,
  });
  upsertExternalUser(catalystApp, email, user.user_id);

  // The passphrase is returned exactly once, to the sharer, and is never e-mailed.
  res.json({ success: true, token, link, passphrase, expiry: exp.expiry, replaced, email_sent: !emailError, email_error: emailError || undefined });
}

app.post('/api/shares/external', async (req, res) => {
  try { await createExternalShare(req, res, 'password'); }
  catch (e) { console.log('external share error:', e.message); res.status(500).json({ success: false, error: 'Could not create the external share' }); }
});

app.post('/api/shares/external/folder', async (req, res) => {
  try { await createExternalShare(req, res, 'folder'); }
  catch (e) { console.log('external folder share error:', e.message); res.status(500).json({ success: false, error: 'Could not create the external share' }); }
});

app.put('/api/external/password/:token', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const { passphrase, password_id, name, username, password, url, notes, category } = req.body;

    const { share, error, status } = await validateExternalShare(catalystApp, req.params.token, passphrase);
    if (error) return res.status(status).json({ success: false, error });

    if (!['external', 'external_folder'].includes(share.share_type)) {
      return res.status(400).json({ success: false, error: 'Invalid share type' });
    }
    if (!permList(share).includes('edit')) {
      return res.status(403).json({ success: false, error: 'This share does not allow editing' });
    }

    const isFolderShare = share.share_type === 'external_folder';
    const targetId = String(isFolderShare ? password_id : share.password_id || '');
    if (!isId(targetId)) return res.status(400).json({ success: false, error: 'password_id is required' });

    const pwRows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT ROWID, folder_id, is_active FROM Passwords WHERE ROWID = ${targetId}`
    ).catch(() => []);
    const pw = pwRows[0] ? (pwRows[0].Passwords || pwRows[0]) : null;
    if (!pw || pw.is_active === false || pw.is_active === 'false') {
      return res.status(404).json({ success: false, error: 'Password not available' });
    }
    if (isFolderShare) {
      const descendants = await getDescendantFolderIds(catalystApp, share.password_id);
      if (!descendants.has(String(pw.folder_id))) {
        return res.status(403).json({ success: false, error: 'Password not part of this shared folder' });
      }
    }
    if (!clip(name, PW_LIMITS.name)) return res.status(400).json({ success: false, error: 'Name is required' });
    if (password && String(password).length > PW_LIMITS.password) return res.status(400).json({ success: false, error: 'Password is too long' });

    const update = {
      ROWID: targetId, name: clip(name, PW_LIMITS.name), username: clip(username, PW_LIMITS.username),
      url: clip(url, PW_LIMITS.url), notes: String(notes ?? '').slice(0, PW_LIMITS.notes), category: clip(category, PW_LIMITS.category) || 'General',
    };
    if (password) update.password = encrypt(String(password)); // empty = keep the current secret
    const row = await catalystApp.datastore().table('Passwords').updateRow(update);
    clearAttempts(req.params.token);

    logActivity(catalystApp, {
      action: 'Password edited externally', user_id: '', user_email: share.shared_with || '',
      password_id: String(targetId), details: `"${name}" edited by external user (${share.shared_with})`,
    });

    res.json({ success: true, data: withoutSecret(row) });
  } catch(e) {
    console.log('external edit error:', e.message);
    res.status(500).json({ success: false, error: 'Could not save the change' });
  }
});

app.post('/api/external/password/:token/delete', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const { passphrase, password_id } = req.body;

    const { share, error, status } = await validateExternalShare(catalystApp, req.params.token, passphrase);
    if (error) return res.status(status).json({ success: false, error });

    if (!permList(share).includes('delete')) {
      return res.status(403).json({ success: false, error: 'This share does not allow deletion' });
    }

    const isFolderShare = share.share_type === 'external_folder';
    const targetId = String(isFolderShare ? password_id : share.password_id || '');
    if (!isId(targetId)) return res.status(400).json({ success: false, error: 'password_id is required' });

    const pwRows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT folder_id, name, is_active FROM Passwords WHERE ROWID = ${targetId}`
    ).catch(() => []);
    const pw = pwRows[0] ? (pwRows[0].Passwords || pwRows[0]) : null;
    if (!pw || pw.is_active === false || pw.is_active === 'false') {
      return res.status(404).json({ success: false, error: 'Password not available' });
    }
    if (isFolderShare) {
      const descendants = await getDescendantFolderIds(catalystApp, share.password_id);
      if (!descendants.has(String(pw.folder_id))) {
        return res.status(403).json({ success: false, error: 'Password not part of this shared folder' });
      }
    }
    const nameForLog = pw.name || '';

    await catalystApp.datastore().table('Passwords').deleteRow(targetId);
    await purgeShares(catalystApp, { passwordIds: [targetId] });
    clearAttempts(req.params.token);

    logActivity(catalystApp, {
      action: 'Password deleted externally', user_id: '', user_email: share.shared_with || '',
      password_id: String(targetId), details: `"${nameForLog}" deleted by external user (${share.shared_with})`,
    });

    res.json({ success: true });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ── SHARE VALIDATION ──────────────────────────────────────────────────────────

app.get('/api/shares/received', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

    const zcql    = catalystApp.zcql();
    const teamIds = (await getUserTeamIds(catalystApp, user.user_id)).filter(isId);

    // Only this user's shares (direct by e-mail, or via one of their teams), paged so nothing is
    // dropped past ZCQL's 300-row limit. Never scan the whole PasswordShares table.
    const SHARE_COLS = 'ROWID, password_id, share_type, shared_with, permissions, expiry, is_viewed, created_by';
    const [direct, viaTeams] = await Promise.all([
      selectAll(zcql, `SELECT ${SHARE_COLS} FROM PasswordShares WHERE share_type = 'user' AND shared_with = '${escapeLike(user.email_id)}' ORDER BY ROWID`).catch(() => []),
      teamIds.length
        ? selectAll(zcql, `SELECT ${SHARE_COLS} FROM PasswordShares WHERE share_type = 'team' AND shared_with IN (${teamIds.map(id => `'${id}'`).join(',')}) ORDER BY ROWID`).catch(() => [])
        : [],
    ]);

    const relevant = [...direct, ...viaTeams]
      .map(r => r.PasswordShares || r)
      .filter(s => shareIsActive(s) &&
        (s.share_type === 'user' ? s.shared_with === user.email_id : teamIds.includes(String(s.shared_with))));

    if (relevant.length === 0) return res.json({ success: true, data: [] });

    // Mark as viewed in bulk (one write per 200 rows instead of one per share).
    const toMark = relevant.filter(s => s.is_viewed === false || s.is_viewed === 'false');
    if (toMark.length > 0) {
      const shareTable = catalystApp.datastore().table('PasswordShares');
      chunk(toMark.map(s => ({ ROWID: s.ROWID, is_viewed: true })), 200)
        .forEach(rows => shareTable.updateRows(rows).catch(e => console.log('mark-viewed error:', e.message)));
    }

    const pwIds  = [...new Set(relevant.map(s => String(s.password_id)))].filter(isId);
    const PW_COLS = 'ROWID, name, category, username, password, url, notes, folder_id, is_active';

    const [pwRows, allUsers, imgRows] = await Promise.all([
      Promise.all(chunk(pwIds, 200).map(ids =>
        zcql.executeZCQLQuery(`SELECT ${PW_COLS} FROM Passwords WHERE ROWID IN (${ids.join(',')})`).catch(() => [])
      )).then(parts => parts.flat()),
      getAllUsersCached(catalystApp).catch(() => []),
      getProfileImageRowsCached(catalystApp),
    ]);
    const pwMap = mapBy(pwRows.map(r => r.Passwords || r), p => p.ROWID);
    const sharedTotp = await totpIdSet(catalystApp, { ids: pwIds });

    const userNameMap = {};
    allUsers.forEach(u => {
      userNameMap[String(u.user_id)] = `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.email_id;
    });
    const userImageMap = {};
    imgRows.forEach(r => {
      const u = r.Users || r;
      if (u.user_id && u.profile_image) userImageMap[String(u.user_id)] = u.profile_image;
    });

    const result = relevant.map(s => {
      const pw = pwMap[String(s.password_id)];
      if (!pw) return null;
      const isInactive = pw.is_active === false || pw.is_active === 'false';
      return {
        share_id: s.ROWID, password_id: pw.ROWID, folder_id: pw.folder_id || '',
        name: pw.name, category: pw.category, username: pw.username,
        password: null, has_password: !!pw.password, url: pw.url, notes: isInactive ? null : pw.notes,
        has_totp: sharedTotp.has(String(pw.ROWID)),
        expiry: s.expiry, permissions: isInactive ? [] : permList(s),
        is_active: !isInactive,
        shared_by_name:  userNameMap[String(s.created_by)]  || 'Unknown user',
        shared_by_image: userImageMap[String(s.created_by)] || null,
      };
    }).filter(Boolean);

    res.json({ success: true, data: result });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.get('/api/shares/validate/:token', async (req, res) => {
  try {
    if (!TOKEN_RE.test(req.params.token || '')) return res.status(404).json({ success: false, error: 'Invalid or expired link' });
    const catalystApp = initApp(req);
    const rows = await catalystApp.zcql().executeZCQLQuery(
      `SELECT * FROM PasswordShares WHERE token = '${req.params.token}'`
    );
    if (!rows?.length) return res.status(404).json({ success: false, error: 'Invalid or expired link' });

    const share      = rows[0].PasswordShares || rows[0];
    if (!['external', 'external_folder'].includes(share.share_type)) return res.status(404).json({ success: false, error: 'Invalid or expired link' });
    if (!share.expiry || !shareIsActive(share)) return res.status(410).json({ success: false, error: 'This link has expired' });

    // Nothing that identifies the item: only what the landing page needs before the passphrase.
    res.json({ success: true, share: {
      description: share.description, expiry: share.expiry, share_type: share.share_type,
    }});
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/shares/verify-passphrase', async (req, res) => {
  try {
    const catalystApp = initApp(req);
    const zcql        = catalystApp.zcql();
    const { token, passphrase } = req.body;

    if (!token || !passphrase) {
      return res.status(400).json({ success: false, error: 'Token and passphrase are required' });
    }
    if (!TOKEN_RE.test(String(token))) return res.status(404).json({ success: false, error: 'Invalid link' });

    const limit = checkRateLimit(token);
    if (!limit.allowed) {
      return res.status(429).json({
        success: false,
        error: `Too many failed attempts. Try again in ${limit.remainingMin} minute${limit.remainingMin > 1 ? 's' : ''}.`,
      });
    }

    const rows = await zcql.executeZCQLQuery(
      `SELECT * FROM PasswordShares WHERE token = '${token}'`
    );
    if (!rows?.length) return res.status(404).json({ success: false, error: 'Invalid link' });

    const share      = rows[0].PasswordShares || rows[0];
    if (!['external', 'external_folder'].includes(share.share_type)) return res.status(404).json({ success: false, error: 'Invalid link' });
    if (!share.expiry || !shareIsActive(share)) return res.status(410).json({ success: false, error: 'This link has expired' });

    if (!(await verifyPassphrase(share.passphrase, String(passphrase)))) {
          const attemptsLeft = recordFailedAttempt(token);
          if (attemptsLeft === 0) notifyShareOwner(catalystApp, share, 'external_share_locked', 'External link locked', 'Too many wrong passphrase attempts — the link is temporarily locked.');
          return res.status(401).json({
            success: false,
            error: `Incorrect passphrase. ${attemptsLeft} attempt${attemptsLeft !== 1 ? 's' : ''} remaining.`,
          });
        }

    clearAttempts(token);

    const isFolderShare = share.share_type === 'external_folder';
    const [, dataRows] = await Promise.all([
      catalystApp.datastore().table('PasswordShares').updateRow({ ROWID: share.ROWID, is_viewed: true }),
      isFolderShare
        ? zcql.executeZCQLQuery(`SELECT * FROM Passwords WHERE folder_id = '${share.password_id}'`).then(async pwRows => {
            let folderName = 'Shared Folder', folderActive = true;
            const folderRows = await zcql.executeZCQLQuery(
              `SELECT name, is_active FROM Folders WHERE ROWID = ${share.password_id}`
            ).catch(() => []);
            if (folderRows.length > 0) {
              const f = folderRows[0].Folders || folderRows[0];
              folderName = f.name;
              folderActive = !(f.is_active === false || f.is_active === 'false');
            }
            // Paused folders and paused passwords are never released to external recipients.
            const live = folderActive ? pwRows.map(r => r.Passwords || r).filter(p => !(p.is_active === false || p.is_active === 'false')) : [];
            return { type: 'folder', folderName, folderActive, passwords: live };
          })
        : zcql.executeZCQLQuery(`SELECT * FROM Passwords WHERE ROWID = ${share.password_id}`)
            .then(pwRows => ({ type: 'password', pw: pwRows[0] ? (pwRows[0].Passwords || pwRows[0]) : null })),
    ]);

    const itemName = dataRows.type === 'folder' ? dataRows.folderName : dataRows.pw?.name || '';
    logActivity(catalystApp, {
      action: isFolderShare ? 'External folder share viewed' : 'External share viewed',
      user_id: '', user_email: share.shared_with || '',
      password_id: String(share.password_id),
      details: itemName ? `"${itemName}" viewed by external user` : 'Viewed by external user',
    });
    notifyShareOwner(catalystApp, share, 'external_share_viewed', isFolderShare ? 'External folder opened' : 'External share opened',
      `${share.shared_with || 'An external user'} opened ${itemName ? `"${itemName}"` : 'your shared link'}`, itemName);

    if (isFolderShare) {
      return res.json({
        success: true, share_type: 'external_folder',
        folder_name: dataRows.folderName, expiry: share.expiry,
        permissions: permList(share),
        passwords: dataRows.passwords.map(pw => ({
          ROWID: pw.ROWID, name: pw.name, username: pw.username,
          password: decrypt(pw.password), url: pw.url, notes: pw.notes, category: pw.category,
        })),
      });
    }

    if (!dataRows.pw || dataRows.pw.is_active === false || dataRows.pw.is_active === 'false') {
      return res.status(404).json({ success: false, error: 'This password is no longer available' });
    }
    const pw = dataRows.pw;
    res.json({
      success: true, share_type: 'password', expiry: share.expiry,
      permissions: permList(share),
      password: {
        name: pw.name, username: pw.username, password: decrypt(pw.password),
        url: pw.url, notes: pw.notes, expiry: share.expiry,
      },
    });
  } catch(e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// // ── UNREAD COUNTS & MARK VIEWED ───────────────────────────────────────────────

// app.get('/api/shares/unread-counts', async (req, res) => {
//   try {
//     const catalystApp = initApp(req);
//     const user = await getCurrentUser(req, catalystApp);
//     if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

//     const zcql = catalystApp.zcql();
//     const now2 = new Date();

//     const [teamRows, shareRows] = await Promise.all([
//       zcql.executeZCQLQuery(`SELECT team_id FROM TeamMembers WHERE user_id = '${user.user_id}'`).catch(() => []),
//       zcql.executeZCQLQuery(`SELECT * FROM PasswordShares`).catch(() => []),
//     ]);

//     const userTeamIds = teamRows.map(r => String((r.TeamMembers || r).team_id));
//     const allShares   = shareRows.map(r => r.PasswordShares || r);

//     let passwords = 0, folders = 0;
//     for (const s of allShares) {
//       if (s.is_viewed !== false && s.is_viewed !== 'false') continue;
//       if (s.share_type === 'external' || s.share_type === 'external_folder') continue;
//       if (s.expiry && new Date(s.expiry.replace(' ', 'T') + 'Z') < now2) continue;
//       if (s.shared_with !== user.email_id && !userTeamIds.includes(String(s.shared_with))) continue;
//       if (s.share_type === 'folder') folders++; else passwords++;
//     }

//     res.json({ success: true, data: { passwords, folders } });
//   } catch(e) {
//     res.status(500).json({ success: false, error: e.message });
//   }
// });

// app.post('/api/shares/mark-viewed', async (req, res) => {
//   try {
//     const catalystApp = initApp(req);
//     const user = await getCurrentUser(req, catalystApp);
//     if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });

//     const zcql = catalystApp.zcql();

//     const [teamRows, shareRows] = await Promise.all([
//       zcql.executeZCQLQuery(`SELECT team_id FROM TeamMembers WHERE user_id = '${user.user_id}'`).catch(() => []),
//       zcql.executeZCQLQuery(`SELECT ROWID, share_type, shared_with, is_viewed FROM PasswordShares`).catch(() => []),
//     ]);

//     const userTeamIds = teamRows.map(r => String((r.TeamMembers || r).team_id));
//     const type        = req.body.type;
//     const allShares    = shareRows.map(r => r.PasswordShares || r);

//     const toMark = allShares.filter(s => {
//       if (s.is_viewed !== false && s.is_viewed !== 'false') return false;
//       const isForMe     = s.shared_with === user.email_id;
//       const isForMyTeam = userTeamIds.includes(String(s.shared_with));
//       if (!isForMe && !isForMyTeam) return false;
//       if (type === 'folders')   return s.share_type === 'folder';
//       if (type === 'passwords') return s.share_type === 'user' || s.share_type === 'team';
//       return false;
//     });

//     const table = catalystApp.datastore().table('PasswordShares');
//     await Promise.all(toMark.map(s => table.updateRow({ ROWID: s.ROWID, is_viewed: true })));

//     res.json({ success: true, marked: toMark.length });
//   } catch(e) {
//     res.status(500).json({ success: false, error: e.message });
//   }
// });

// ── TEAM CHAT ─────────────────────────────────────────────────────────────────
require('./chat')(app);

// ── BUG REPORTS ───────────────────────────────────────────────────────────────
require('./bugReports')(app);

// ── TEMPORARY ACCESS (request → approve → share with an end time) ─────────────
require('./accessRequests')(app, { upsertShare });
require('./credentialSets').registerCredentialSets(app, { initApp, getCurrentUser, resolveShareTarget, isTeamMemberOf });

module.exports = app;