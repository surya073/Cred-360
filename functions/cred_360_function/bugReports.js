'use strict';

// In-app bug reports. Registered onto the main Express app (see index.js).
//
// Data Store table `BugReports` (create once, see BUG_REPORTS_SETUP.md):
//   bug_reference, title, description, category, severity, status, reported_by, reporter_email,
//   page_url, browser_info, screenshot_file_id, assigned_to, resolution_notes, created_time, updated_time
// Screenshots are stored in Stratus (storage.js, area `bug`), read and written with the admin scope.
//
// Access: anyone signed in can file a report and read their own; Admins can read and triage all.
// Screenshots are never public. They are streamed through this function after the same check.

const fs = require('fs');
const crypto = require('crypto');
const catalyst = require('zcatalyst-sdk-node');
const { getCurrentUser, now, notify, displayName, getAllUsersCached, mapBy } = require('shared-utils/helpers');
const { roleOf } = require('shared-utils/roles');
const { clip, rateLimit, isId } = require('shared-utils/security');
const storage = require('./storage');

const TABLE = 'BugReports';
const MAX_SHOT = 5 * 1024 * 1024;

const CATEGORIES = ['ui', 'functional', 'performance', 'login', 'security', 'chat', 'notification', 'other'];
const SEVERITIES = ['low', 'medium', 'high', 'critical'];
const STATUSES = ['open', 'in_progress', 'resolved', 'closed', 'wont_fix'];
const STATUS_LABEL = { open: 'Open', in_progress: 'In progress', resolved: 'Resolved', closed: 'Closed', wont_fix: "Won't fix" };

const unwrap = (r) => r[TABLE] || r;
const isAdmin = (u) => roleOf(u) === 'Admin';
const adminApp = (req) => catalyst.initialize(req, { scope: 'admin' });

// Real type from the bytes, not the file name or the browser-supplied MIME type.
function sniffImage(buf) {
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { ext: 'png', mime: 'image/png' };
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  return null;
}

function reference() {
  const d = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `BUG-${d}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

function shape(r, names = {}) {
  return {
    ROWID: String(r.ROWID), bug_reference: r.bug_reference, title: r.title, description: r.description,
    category: r.category, severity: r.severity, status: r.status || 'open',
    reported_by: r.reported_by, reporter_email: r.reporter_email, reporter_name: names[String(r.reported_by)] || r.reporter_email,
    page_url: r.page_url, browser_info: r.browser_info, has_screenshot: !!r.screenshot_file_id,
    assigned_to: r.assigned_to || '', assigned_to_name: r.assigned_to ? (names[String(r.assigned_to)] || '') : '',
    resolution_notes: r.resolution_notes || '', created_time: r.created_time, updated_time: r.updated_time,
  };
}

async function nameMap(app) {
  const users = await getAllUsersCached(app).catch(() => []);
  const m = {};
  users.forEach(u => { m[String(u.user_id)] = displayName(u); });
  return m;
}

const fail = (res, e, msg) => {
  console.log(`bug-reports: ${msg}:`, e && e.message);
  const missing = /table|BugReports|invalid.*input|does not exist/i.test(String(e && e.message));
  res.status(500).json({ success: false, error: missing ? 'Bug reporting is not set up yet (BugReports table missing). Ask an admin.' : msg });
};

module.exports = function registerBugRoutes(app) {

  app.post('/api/bug-reports', async (req, res) => {
    const file = req.files?.screenshot;
    try {
      const catalystApp = catalyst.initialize(req);
      const user = await getCurrentUser(req, catalystApp);
      if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
      if (!rateLimit(`bug:${user.user_id}`, 10, 60 * 60 * 1000)) {
        return res.status(429).json({ success: false, error: 'You have filed many reports in the last hour. Please try again later.' });
      }

      const b = req.body || {};
      const title = clip(b.title, 150);
      const description = String(b.description ?? '').trim().slice(0, 5000);
      if (!title) return res.status(400).json({ success: false, error: 'Give the bug a short title' });
      if (!description) return res.status(400).json({ success: false, error: 'Describe what happened' });
      const category = CATEGORIES.includes(b.category) ? b.category : 'other';
      const severity = SEVERITIES.includes(b.severity) ? b.severity : 'medium';

      let screenshotId = '';
      if (file) {
        if (Array.isArray(file)) return res.status(400).json({ success: false, error: 'Attach one screenshot only' });
        if (file.size > MAX_SHOT) return res.status(413).json({ success: false, error: 'Screenshot must be 5 MB or smaller' });
        const head = Buffer.alloc(16);
        const fd = fs.openSync(file.tempFilePath, 'r');
        try { fs.readSync(fd, head, 0, 16, 0); } finally { fs.closeSync(fd); }
        const kind = sniffImage(head);
        if (!kind) return res.status(400).json({ success: false, error: 'Screenshot must be a PNG, JPEG or WebP image' });
        // At most 5 MB, so read it whole: a buffer has a known length and no stream to leak.
        screenshotId = await storage.put(adminApp(req), 'bug', fs.readFileSync(file.tempFilePath), kind.mime);
      }

      const stamp = now();
      const fields = {
        bug_reference: reference(), title, description, category, severity, status: 'open',
        reported_by: String(user.user_id), reporter_email: user.email_id,
        page_url: clip(b.page_url, 1000), browser_info: clip(b.browser_info, 1000),
        created_time: stamp, updated_time: stamp,
      };
      if (screenshotId) fields.screenshot_file_id = screenshotId;
      // Users without insert permission on the table still file reports: the row is written
      // with the app scope after the checks above.
      const row = await adminApp(req).datastore().table(TABLE).insertRow(fields);

      // Tell admins about high and critical reports straight away. Others are visible in the list.
      let notify_to = [];
      if (severity === 'high' || severity === 'critical') {
        const users = await getAllUsersCached(catalystApp).catch(() => []);
        const admins = users.filter(u => roleOf(u) === 'Admin' && String(u.user_id) !== String(user.user_id));
        notify_to = await notify(catalystApp, {
          event_type: 'bug_reported', ref_id: String(row.ROWID), ref_name: fields.bug_reference,
          actor_id: user.user_id, actor_name: displayName(user),
          title: `${severity === 'critical' ? 'Critical' : 'High'} bug reported`,
          details: `${displayName(user)} reported "${title}" (${fields.bug_reference})`,
        }, admins.map(a => ({ type: 'user', id: a.user_id }))).catch(() => []);
      }

      res.json({ success: true, data: shape({ ...fields, ...row }, { [String(user.user_id)]: displayName(user) }), notify_to });
    } catch (e) {
      fail(res, e, 'Could not submit the report');
    } finally {
      if (file?.tempFilePath) fs.unlink(file.tempFilePath, () => {});
    }
  });

  app.get('/api/bug-reports', async (req, res) => {
    try {
      const catalystApp = catalyst.initialize(req);
      const user = await getCurrentUser(req, catalystApp);
      if (!user) return res.status(401).json({ success: false, error: 'Not authenticated' });
      const admin = isAdmin(user);
      const scope = req.query.scope === 'all' ? 'all' : 'mine';
      if (scope === 'all' && !admin) return res.status(403).json({ success: false, error: 'Only admins can see every report' });

      const where = [];
      if (scope === 'mine') where.push(`reported_by = '${user.user_id}'`);
      if (STATUSES.includes(req.query.status)) where.push(`status = '${req.query.status}'`);
      if (SEVERITIES.includes(req.query.severity)) where.push(`severity = '${req.query.severity}'`);
      if (CATEGORIES.includes(req.query.category)) where.push(`category = '${req.query.category}'`);
      const w = where.length ? ` WHERE ${where.join(' AND ')}` : '';
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
      const page = Math.max(parseInt(req.query.page, 10) || 1, 1);

      const zcql = adminApp(req).zcql();
      const [rows, countRows, names] = await Promise.all([
        zcql.executeZCQLQuery(`SELECT * FROM ${TABLE}${w} ORDER BY created_time DESC LIMIT ${(page - 1) * limit}, ${limit}`),
        zcql.executeZCQLQuery(`SELECT COUNT(ROWID) FROM ${TABLE}${w}`).catch(() => []),
        nameMap(catalystApp),
      ]);
      const c = countRows[0] ? unwrap(countRows[0]) : {};
      const total = Number(c['COUNT(ROWID)'] ?? c.ROWID ?? Object.values(c)[0] ?? rows.length) || 0;

      res.json({ success: true, data: rows.map(unwrap).map(r => shape(r, names)), total, page, limit, is_admin: admin });
    } catch (e) {
      fail(res, e, 'Could not load reports');
    }
  });

  async function loadReport(req, res) {
    const catalystApp = catalyst.initialize(req);
    const user = await getCurrentUser(req, catalystApp);
    if (!user) { res.status(401).json({ success: false, error: 'Not authenticated' }); return null; }
    if (!isId(req.params.id)) { res.status(400).json({ success: false, error: 'Invalid id' }); return null; }
    const rows = await adminApp(req).zcql().executeZCQLQuery(`SELECT * FROM ${TABLE} WHERE ROWID = ${req.params.id}`);
    const report = rows[0] ? unwrap(rows[0]) : null;
    // Someone else's report answers 404, not 403, so report ids cannot be probed.
    if (!report || (!isAdmin(user) && String(report.reported_by) !== String(user.user_id))) {
      res.status(404).json({ success: false, error: 'Report not found' });
      return null;
    }
    return { catalystApp, user, report };
  }

  app.get('/api/bug-reports/:id/screenshot', async (req, res) => {
    try {
      const ctx = await loadReport(req, res);
      if (!ctx) return;
      if (!ctx.report.screenshot_file_id) return res.status(404).json({ success: false, error: 'No screenshot' });
      let buffer;
      try {
        buffer = await storage.get(adminApp(req), 'bug', String(ctx.report.screenshot_file_id));
      } catch (e) {
        if (e.notFound) return res.status(404).json({ success: false, error: 'Screenshot not found' });
        throw e;
      }
      const kind = sniffImage(buffer.subarray(0, 16));
      res.setHeader('Content-Type', kind ? kind.mime : 'application/octet-stream');
      res.setHeader('Content-Disposition', 'inline; filename="screenshot"');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(buffer);
    } catch (e) {
      fail(res, e, 'Could not load the screenshot');
    }
  });

  app.patch('/api/bug-reports/:id', async (req, res) => {
    try {
      const ctx = await loadReport(req, res);
      if (!ctx) return;
      if (!isAdmin(ctx.user)) return res.status(403).json({ success: false, error: 'Only admins can update reports' });

      const b = req.body || {};
      const update = { ROWID: String(ctx.report.ROWID), updated_time: now() };
      if (b.status !== undefined) {
        if (!STATUSES.includes(b.status)) return res.status(400).json({ success: false, error: 'Invalid status' });
        update.status = b.status;
      }
      if (b.assigned_to !== undefined) {
        const a = String(b.assigned_to || '');
        if (a && !isId(a)) return res.status(400).json({ success: false, error: 'Invalid assignee' });
        if (a) {
          const users = await getAllUsersCached(ctx.catalystApp).catch(() => []);
          if (!mapBy(users, u => u.user_id)[a]) return res.status(400).json({ success: false, error: 'Assignee not found' });
        }
        update.assigned_to = a;
      }
      if (b.resolution_notes !== undefined) update.resolution_notes = String(b.resolution_notes || '').slice(0, 5000);

      const row = await adminApp(req).datastore().table(TABLE).updateRow(update);
      const merged = { ...ctx.report, ...row, ...update };

      // The reporter hears about status changes on their report.
      let notify_to = [];
      if (update.status && update.status !== ctx.report.status && String(ctx.report.reported_by) !== String(ctx.user.user_id)) {
        notify_to = await notify(ctx.catalystApp, {
          event_type: 'bug_status_changed', ref_id: String(ctx.report.ROWID), ref_name: ctx.report.bug_reference,
          actor_id: ctx.user.user_id, actor_name: displayName(ctx.user),
          title: `Bug report ${STATUS_LABEL[update.status].toLowerCase()}`,
          details: `Your report "${ctx.report.title}" (${ctx.report.bug_reference}) is now ${STATUS_LABEL[update.status]}`,
        }, [{ type: 'user', id: ctx.report.reported_by }]).catch(() => []);
      }
      res.json({ success: true, data: shape(merged, await nameMap(ctx.catalystApp)), notify_to });
    } catch (e) {
      fail(res, e, 'Could not update the report');
    }
  });
};

module.exports.sniffImage = sniffImage;
