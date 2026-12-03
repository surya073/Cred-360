'use strict';

// Cross-cutting request hardening shared by every function. Call applySecurity(app) right after
// `const app = express()` and before any route is registered.
//
//  1. Route-parameter validation: every :id-like parameter must be a Data Store ROWID (digits only)
//     and every :token a 64-char hex share token. ZCQL queries are built with template strings, so
//     this blocks injection through URLs for all routes at once, and malformed ids get a clean 400.
//  2. Security headers on every API response, plus `Cache-Control: no-store` so no browser or proxy
//     keeps a copy of credential data (routes that serve immutable files set their own header).

const ID_RE = /^\d{1,20}$/;
const TOKEN_RE = /^[a-f0-9]{64}$/;
const ID_PARAMS = ['id', 'teamId', 'memberId', 'mid', 'fileId', 'userId', 'folderId', 'passwordId', 'shareId', 'reportId'];

const isId = (v) => ID_RE.test(String(v ?? ''));

function applySecurity(app) {
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // X-Frame-Options is set by the Catalyst gateway (DENY); sending our own would conflict.
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (!res.getHeader('Cache-Control')) res.setHeader('Cache-Control', 'no-store');
    next();
  });

  ID_PARAMS.forEach((name) => {
    app.param(name, (req, res, next, value) => {
      if (!isId(value)) return res.status(400).json({ success: false, error: 'Invalid id' });
      next();
    });
  });
  app.param('token', (req, res, next, value) => {
    if (!TOKEN_RE.test(String(value || ''))) return res.status(404).json({ success: false, error: 'Invalid or expired link' });
    next();
  });
}

// Clamp and trim a user-supplied string. Returns '' for null/undefined.
const clip = (v, max) => String(v ?? '').trim().slice(0, max);

const EMAIL_RE = /^[^\s@'"<>]+@[^\s@'"<>]+\.[^\s@'"<>]{2,}$/;
const isEmail = (v) => EMAIL_RE.test(String(v || '').trim()) && String(v).length <= 254;

// 'YYYY-MM-DD HH:mm:ss' (UTC) as stored in the Data Store; also accepts ISO strings.
// Returns the normalised string or null when the input is not a valid date.
function toUtcStamp(v) {
  if (!v) return null;
  const s = String(v).trim();
  const d = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? new Date(s.replace(' ', 'T') + 'Z') : new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

// Simple fixed-window limiter, per function instance. It cannot stop a distributed attacker on its
// own (instances do not share memory), but it caps bursts from one session cheaply without any
// extra Data Store reads.
const buckets = new Map();
function rateLimit(key, max, windowMs) {
  const t = Date.now();
  const b = buckets.get(key);
  if (!b || b.reset <= t) {
    if (buckets.size > 10000) buckets.clear();
    buckets.set(key, { n: 1, reset: t + windowMs });
    return true;
  }
  b.n += 1;
  return b.n <= max;
}

module.exports = { applySecurity, isId, ID_RE, TOKEN_RE, clip, isEmail, toUtcStamp, rateLimit };
