'use strict';

function permList(share) {
  return (share.permissions || '').split(',').map(p => p.trim()).filter(Boolean);
}

function shareIsActive(share) {
  if (!share.expiry) return true;
  return new Date(share.expiry.replace(' ', 'T') + 'Z') > new Date();
}

async function getUserTeamIds(catalystApp, userId) {
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT team_id FROM TeamMembers WHERE user_id = '${userId}'`
  ).catch(() => []);
  return rows.map(r => String((r.TeamMembers || r).team_id));
}

const ID_RE = /^\d{1,20}$/;
const isOff = (v) => v === false || v === 'false';
const q = (v) => String(v ?? '').replace(/'/g, "''");

// All folder IDs covered by a folder share (root + every nested sub-folder). One query per level,
// with each level's id list batched and paged so a wide tree is never cut off at 300 rows.
async function getDescendantFolderIds(catalystApp, rootFolderId) {
  const zcql = catalystApp.zcql();
  const all = new Set([String(rootFolderId)]);
  let frontier = [String(rootFolderId)].filter(id => ID_RE.test(id));
  for (let depth = 0; frontier.length && depth < 50; depth++) {
    const next = [];
    for (let i = 0; i < frontier.length; i += 200) {
      const ids = frontier.slice(i, i + 200).join(',');
      for (let page = 0; page < 50; page++) {
        const rows = await zcql.executeZCQLQuery(
          `SELECT ROWID FROM Folders WHERE parent_folder_id IN (${ids}) ORDER BY ROWID LIMIT ${page * 300}, 300`
        ).catch(() => []);
        rows.forEach(r => {
          const id = String((r.Folders || r).ROWID);
          if (!all.has(id)) { all.add(id); next.push(id); }
        });
        if (rows.length < 300) break;
      }
    }
    frontier = next;
  }
  return all;
}

// The folder and every ancestor up to the top, as [{ id, active }], nearest first. A share on any
// of them covers the folder, so access needs only this short chain instead of walking every shared
// folder's whole subtree. Depth-capped and cycle-safe.
async function getFolderChain(catalystApp, folderId) {
  const zcql = catalystApp.zcql();
  const chain = [];
  const seen = new Set();
  let id = String(folderId || '');
  while (ID_RE.test(id) && !seen.has(id) && chain.length < 50) {
    seen.add(id);
    const rows = await zcql.executeZCQLQuery(
      `SELECT ROWID, parent_folder_id, is_active FROM Folders WHERE ROWID = ${id}`
    );
    const f = rows[0] ? (rows[0].Folders || rows[0]) : null;
    if (!f) break;
    chain.push({ id, active: !isOff(f.is_active) });
    id = String(f.parent_folder_id || '');
  }
  return chain;
}

// "(shared_with = '<email>' OR shared_with IN ('<team>', ...))" for this user.
const recipientFilter = (user, teamIds) => {
  const teams = teamIds.filter(t => ID_RE.test(String(t)));
  return `(shared_with = '${q(user.email_id)}'${teams.length ? ` OR shared_with IN (${teams.map(t => `'${t}'`).join(',')})` : ''})`;
};

// Does an active folder share to this user, with `permission`, sit on an ACTIVE folder in `chain`?
async function folderShareGrants(catalystApp, user, teamIds, chain, permission) {
  const activeRoots = chain.filter(c => c.active).map(c => c.id);
  if (!activeRoots.length) return false;
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT password_id, permissions, expiry FROM PasswordShares WHERE share_type = 'folder' AND password_id IN (${activeRoots.map(id => `'${id}'`).join(',')}) AND ${recipientFilter(user, teamIds)}`
  );
  return rows.some(r => { const s = r.PasswordShares || r; return shareIsActive(s) && permList(s).includes(permission); });
}

// Can this user do `permission` ('view' | 'edit' | 'delete') on this password?
// Owner -> yes. Otherwise a direct share (user or team) or a folder share on the password's folder
// or any of its ancestors (the shared root folder must be active). About 2 + depth small queries,
// mostly in parallel, whatever the number of shares. A failed lookup denies access.
async function userCanOnPassword(catalystApp, user, passwordRow, permission) {
  if (String(passwordRow.owner_id) === String(user.user_id)) return true;
  if (isOff(passwordRow.is_active)) return false;
  try {
    const [teamIds, chain] = await Promise.all([
      getUserTeamIds(catalystApp, user.user_id),
      passwordRow.folder_id ? getFolderChain(catalystApp, passwordRow.folder_id) : [],
    ]);
    const [direct, viaFolder] = await Promise.all([
      catalystApp.zcql().executeZCQLQuery(
        `SELECT permissions, expiry FROM PasswordShares WHERE password_id = '${q(passwordRow.ROWID)}' AND share_type IN ('user','team') AND ${recipientFilter(user, teamIds)}`
      ).then(rows => rows.some(r => { const s = r.PasswordShares || r; return shareIsActive(s) && permList(s).includes(permission); })),
      chain.length ? folderShareGrants(catalystApp, user, teamIds, chain, permission) : false,
    ]);
    return direct || viaFolder;
  } catch (e) {
    console.log('userCanOnPassword error:', e.message);
    return false;
  }
}

// Can this user do `permission` on this folder? A share on the folder itself or any ancestor
// counts, provided that shared folder is active (the same rule as for passwords).
async function userCanOnFolder(catalystApp, user, folderRow, permission) {
  if (String(folderRow.owner_id) === String(user.user_id)) return true;
  if (isOff(folderRow.is_active)) return false;
  try {
    const [teamIds, chain] = await Promise.all([
      getUserTeamIds(catalystApp, user.user_id),
      getFolderChain(catalystApp, folderRow.ROWID),
    ]);
    return await folderShareGrants(catalystApp, user, teamIds, chain, permission);
  } catch (e) {
    console.log('userCanOnFolder error:', e.message);
    return false;
  }
}

// ── External-share passphrases ────────────────────────────────────────────
// New shares store only a salted scrypt hash: "s1:<salt hex>:<hash hex>". Rows created before this
// change hold the plaintext passphrase; they still verify (constant-time) so existing links keep
// working, and they are never written back in plaintext.
const crypto = require('crypto');
const TOKEN_RE = /^[a-f0-9]{64}$/;
const PASS_PREFIX = 's1:';

// scrypt is deliberately CPU-heavy. The async form runs on the libuv thread pool, so checking a
// passphrase (a public, unauthenticated route) never blocks every other request on the instance.
const scrypt = (pass, salt) => new Promise((resolve, reject) =>
  crypto.scrypt(pass, salt, 32, (err, key) => (err ? reject(err) : resolve(key))));

async function hashPassphrase(passphrase) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(String(passphrase), salt);
  return `${PASS_PREFIX}${salt.toString('hex')}:${hash.toString('hex')}`;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

async function verifyPassphrase(stored, supplied) {
  if (!stored || !supplied) return false;
  const s = String(stored);
  if (s.startsWith(PASS_PREFIX)) {
    const [saltHex, hashHex] = s.slice(PASS_PREFIX.length).split(':');
    if (!saltHex || !hashHex) return false;
    const got = await scrypt(String(supplied), Buffer.from(saltHex, 'hex'));
    const want = Buffer.from(hashHex, 'hex');
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }
  return safeEqual(s, supplied); // legacy plaintext row
}

// Validates a public external-share request: token shape, rate limit, expiry, passphrase.
// Every caller is unauthenticated, so nothing user-supplied reaches ZCQL unchecked.
async function validateExternalShare(catalystApp, token, passphrase) {
  if (!TOKEN_RE.test(String(token || ''))) return { error: 'Invalid link', status: 404 };
  if (!passphrase) return { error: 'Passphrase is required', status: 400 };
  const limit = checkRateLimit(token);
  if (!limit.allowed) return { error: `Too many failed attempts. Try again in ${limit.remainingMin} minute(s).`, status: 429 };
  const rows = await catalystApp.zcql().executeZCQLQuery(
    `SELECT * FROM PasswordShares WHERE token = '${token}'`
  );
  if (!rows?.length) return { error: 'Invalid link', status: 404 };
  const share = rows[0].PasswordShares || rows[0];
  if (!['external', 'external_folder'].includes(share.share_type)) return { error: 'Invalid link', status: 404 };
  if (!share.expiry || !shareIsActive(share)) return { error: 'This link has expired', status: 410 };
  if (!(await verifyPassphrase(share.passphrase, passphrase))) {
    recordFailedAttempt(token);
    return { error: 'Incorrect passphrase', status: 401 };
  }
  return { share };
}

// ── Simple in-memory rate limiter ─────────────────────────────────────────
// Tracks failed passphrase attempts per token
// Resets on success; blocks after 5 failures for 15 minutes
const passphraseAttempts = new Map();
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000; // failures older than this (without a block) are forgotten

function checkRateLimit(token) {
  const now  = Date.now();
  const entry = passphraseAttempts.get(token);

  if (!entry) return { allowed: true };

  // If blocked and window not expired yet
  if (entry.blocked && now < entry.blockedUntil) {
    const remainingMs  = entry.blockedUntil - now;
    const remainingMin = Math.ceil(remainingMs / 60000);
    return { allowed: false, remainingMin };
  }

  // Block window expired, or old failures that never reached a block: reset
  if ((entry.blocked && now >= entry.blockedUntil) || (!entry.blocked && now - (entry.firstAt || 0) > ATTEMPT_WINDOW_MS)) {
    passphraseAttempts.delete(token);
    return { allowed: true };
  }

  return { allowed: true };
}

function recordFailedAttempt(token) {
  const now   = Date.now();
  const entry = passphraseAttempts.get(token) || { count: 0, blocked: false, firstAt: now };

  entry.count++;

  if (entry.count >= 5) {
    entry.blocked      = true;
    entry.blockedUntil = now + 15 * 60 * 1000;
    console.log(`Rate limit triggered for token: ${token.slice(0, 8)}...`);
  }

  passphraseAttempts.set(token, entry);
  return Math.max(0, 5 - entry.count);
}

function clearAttempts(token) {
  passphraseAttempts.delete(token);
}

// Cleanup stale entries every 30 minutes to prevent memory leak
setInterval(() => {
  const now = Date.now();
  for (const [token, entry] of passphraseAttempts.entries()) {
    if ((entry.blocked && now >= entry.blockedUntil) || (!entry.blocked && now - (entry.firstAt || 0) > ATTEMPT_WINDOW_MS)) {
      passphraseAttempts.delete(token);
    }
  }
}, 30 * 60 * 1000).unref?.(); // never keeps the process alive on its own

module.exports = {
  permList, shareIsActive, getUserTeamIds, getDescendantFolderIds, getFolderChain,
  userCanOnPassword, userCanOnFolder, validateExternalShare,
  checkRateLimit, recordFailedAttempt, clearAttempts,
  hashPassphrase, verifyPassphrase, safeEqual, TOKEN_RE,
};