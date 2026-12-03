'use strict';

// Backend security tests. Run from functions/:  node --test tests/
// Each test drives the real Express routes with a fake Catalyst SDK (see harness.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadFunction, USERS } = require('./harness');

process.env.ENCRYPTION_KEY = 'ab'.repeat(32);
const { encrypt, decrypt } = require('../shared-utils/encryption');
const { hashPassphrase, verifyPassphrase } = require('../shared-utils/permissions');

const ALICE_PW = { ROWID: '501', name: 'Alice GitHub', owner_id: '101', folder_id: '', is_active: true, password: encrypt('alice-secret-1!'), username: 'alice', url: 'github.com', notes: '' };
const BOB_PW   = { ROWID: '502', name: 'Bob AWS', owner_id: '102', folder_id: '', is_active: true, password: encrypt('bob-secret-2!'), username: 'bob', url: 'aws.com', notes: '' };
const pwById = { 501: ALICE_PW, 502: BOB_PW };

// Minimal Data Store for cred_360_function routes.
function coreZcql(extra = []) {
  return [
    ...extra,
    [/FROM Passwords WHERE ROWID = '?(\d+)'?/, (q, m) => (pwById[m[1]] ? [{ Passwords: pwById[m[1]] }] : [])],
    [/FROM Passwords WHERE owner_id = '(\d+)'/, (q, m) => Object.values(pwById).filter(p => p.owner_id === m[1]).map(p => ({ Passwords: p }))],
    [/SELECT team_id FROM TeamMembers WHERE user_id/, () => []],
    [/FROM PasswordShares WHERE password_id = '502' AND share_type IN \('user','team'\) AND \(shared_with = 'alice@test.local'/,
      () => [{ PasswordShares: { ROWID: '700', password_id: '502', share_type: 'user', shared_with: 'alice@test.local', permissions: 'view', expiry: null } }]],
    [/FROM Categories WHERE ROWID = (\d+)/, () => [{ Categories: { ROWID: '42', created_by: '102' } }]],
  ];
}

// ── crypto primitives ──────────────────────────────────────────────────────

test('AES-256-GCM: round trip, random IV per call, tamper detected', () => {
  const a = encrypt('s3cret'), b = encrypt('s3cret');
  assert.notEqual(a, b, 'same plaintext must not give the same ciphertext');
  assert.match(a, /^[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
  assert.equal(decrypt(a), 's3cret');
  const [iv, tag, ct] = a.split(':');
  const flipped = `${iv}:${tag}:${(parseInt(ct[0], 16) ^ 1).toString(16)}${ct.slice(1)}`;
  assert.notEqual(decrypt(flipped), 's3cret', 'a modified ciphertext must not decrypt');
});

test('passphrases are hashed with a salt and still verify; legacy plaintext rows verify', async () => {
  const h1 = await hashPassphrase('ABCD-1234'), h2 = await hashPassphrase('ABCD-1234');
  assert.ok(h1.startsWith('s1:') && h1 !== h2);
  assert.ok(!h1.includes('ABCD-1234'));
  assert.equal(await verifyPassphrase(h1, 'ABCD-1234'), true);
  assert.equal(await verifyPassphrase(h1, 'ABCD-1235'), false);
  assert.equal(await verifyPassphrase('LEGACY-PASS', 'LEGACY-PASS'), true);
  assert.equal(await verifyPassphrase('LEGACY-PASS', 'nope'), false);
  assert.equal(await verifyPassphrase('', ''), false);
});

// ── request hardening ──────────────────────────────────────────────────────

test('route ids that are not ROWIDs are rejected before any query runs (injection guard)', async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: coreZcql() });
  t.after(h.close);
  const r = await h.request('DELETE', `/api/passwords/${encodeURIComponent("1' OR '1'='1")}`, { as: 'alice' });
  assert.equal(r.status, 400);
  assert.equal(h.queries.length, 0);
  const r2 = await h.request('GET', '/api/shares/validate/not-a-token');
  assert.equal(r2.status, 404);
  assert.equal(h.queries.length, 0);
});

test('API responses carry no-store and security headers', async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: coreZcql() });
  t.after(h.close);
  const r = await h.request('GET', '/api/passwords', { as: 'alice' });
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-powered-by'), null);
});

// ── secret exposure ────────────────────────────────────────────────────────

test('password lists never contain decrypted secrets', async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: coreZcql() });
  t.after(h.close);
  const r = await h.request('GET', '/api/passwords', { as: 'alice' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.length, 1);
  assert.equal(r.body.data[0].password, null);
  assert.equal(r.body.data[0].has_password, true);
  assert.ok(['weak', 'moderate', 'strong'].includes(r.body.data[0].strength));
  assert.ok(!r.text.includes('alice-secret-1!'));
});

test('reveal: owner gets the secret, an unshared user is denied, a shared user is audited', async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: coreZcql() });
  t.after(h.close);

  const own = await h.request('POST', '/api/passwords/501/reveal', { as: 'alice', body: {} });
  assert.equal(own.status, 200);
  assert.equal(own.body.password, 'alice-secret-1!');

  const denied = await h.request('POST', '/api/passwords/501/reveal', { as: 'carol', body: {} });
  assert.equal(denied.status, 403);
  assert.ok(!denied.text.includes('alice-secret-1!'));

  h.reset();
  const shared = await h.request('POST', '/api/passwords/502/reveal', { as: 'alice', body: { purpose: 'copy' } });
  assert.equal(shared.status, 200);
  assert.equal(shared.body.password, 'bob-secret-2!');
  await new Promise(r => setImmediate(r));
  assert.ok(h.writes.some(w => w.table === 'ActivityLogs' && /copied/.test(w.arg.details)), 'access to a shared secret is audited');
});

test("a user cannot edit or delete someone else's password without a share", async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: coreZcql() });
  t.after(h.close);
  const put = await h.request('PUT', '/api/passwords/502', { as: 'carol', body: { name: 'pwned', password: 'x' } });
  assert.equal(put.status, 403);
  const del = await h.request('DELETE', '/api/passwords/502', { as: 'carol' });
  assert.equal(del.status, 403);
  assert.equal(h.writes.filter(w => w.table === 'Passwords').length, 0);
});

test('editing without a new password keeps the stored secret', async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: coreZcql() });
  t.after(h.close);
  const r = await h.request('PUT', '/api/passwords/501', { as: 'alice', body: { name: 'Alice GitHub 2', password: '' } });
  assert.equal(r.status, 200);
  const upd = h.writes.find(w => w.table === 'Passwords' && w.op === 'updateRow');
  assert.ok(upd && !('password' in upd.arg), 'password column untouched');
  assert.equal(r.body.data.password, null);
});

test('create validates input and role', async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: coreZcql() });
  t.after(h.close);
  assert.equal((await h.request('POST', '/api/passwords', { as: 'alice', body: { name: '', password: 'x' } })).status, 400);
  assert.equal((await h.request('POST', '/api/passwords', { as: 'alice', body: { name: 'n', password: 'x'.repeat(5000) } })).status, 400);
  const ok = await h.request('POST', '/api/passwords', { as: 'alice', body: { name: 'New', password: 'p@ss' } });
  assert.equal(ok.status, 200);
  const ins = h.writes.find(w => w.table === 'Passwords' && w.op === 'insertRow');
  assert.notEqual(ins.arg.password, 'p@ss', 'stored encrypted');
  assert.equal(decrypt(ins.arg.password), 'p@ss');
  assert.equal(ok.body.data.password, null);
});

test("categories: only the creator (or an admin) can change or delete one", async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: coreZcql() });
  t.after(h.close);
  assert.equal((await h.request('PUT', '/api/categories/42', { as: 'alice', body: { name: 'x' } })).status, 403);
  assert.equal((await h.request('DELETE', '/api/categories/42', { as: 'alice' })).status, 403);
  assert.equal((await h.request('PUT', '/api/categories/42', { as: 'bob', body: { name: 'x' } })).status, 200);
});

// ── external sharing ───────────────────────────────────────────────────────

test("external share: cannot share someone else's password, not even as Admin", async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: coreZcql() });
  t.after(h.close);
  const r = await h.request('POST', '/api/shares/external', { as: 'alice', body: { password_id: '502', client_email: 'x@example.com' } });
  assert.equal(r.status, 403);
  assert.equal((await h.request('POST', '/api/shares/external', { as: 'admin', body: { password_id: '502', client_email: 'x@example.com' } })).status, 403);
  assert.equal(h.mails.length, 0);
  assert.equal(h.writes.filter(w => w.table === 'PasswordShares').length, 0);
});

test('external share: rejects bad e-mail and bad id; interns cannot share', async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: coreZcql() });
  t.after(h.close);
  assert.equal((await h.request('POST', '/api/shares/external', { as: 'alice', body: { password_id: '501', client_email: "a@b.c' OR '1'='1" } })).status, 400);
  assert.equal((await h.request('POST', '/api/shares/external', { as: 'alice', body: { password_id: '501 OR 1=1', client_email: 'x@example.com' } })).status, 400);
  assert.equal((await h.request('POST', '/api/shares/external', { as: 'intern', body: { password_id: '501', client_email: 'x@example.com' } })).status, 403);
});

test('external share: hashed passphrase, capped expiry, e-mail has the link but not the passphrase', async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: coreZcql() });
  t.after(h.close);
  const r = await h.request('POST', '/api/shares/external', { as: 'alice', body: { password_id: '501', client_email: 'Ext@Example.com', expiry: '2099-01-01 00:00:00' } });
  assert.equal(r.status, 200, r.text);
  const ins = h.writes.find(w => w.table === 'PasswordShares' && w.op === 'insertRow');
  assert.equal(ins.arg.shared_with, 'ext@example.com');
  assert.ok(ins.arg.passphrase.startsWith('s1:'), 'stored hashed');
  assert.ok(!ins.arg.passphrase.includes(r.body.passphrase));
  const maxMs = Date.now() + 30 * 86_400_000 + 60_000;
  assert.ok(new Date(ins.arg.expiry.replace(' ', 'T') + 'Z').getTime() <= maxMs, 'expiry capped at 30 days');
  assert.equal(h.mails.length, 1);
  const mailBody = h.mails[0].content;
  assert.ok(mailBody.includes(r.body.token), 'link is in the e-mail');
  assert.ok(!mailBody.includes(r.body.passphrase), 'passphrase is NOT in the e-mail');
  assert.ok(!mailBody.includes('alice-secret-1!'), 'secret is NOT in the e-mail');
});

test('external share: no expiry means the 7-day default, never "forever"', async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: coreZcql() });
  t.after(h.close);
  const r = await h.request('POST', '/api/shares/external', { as: 'alice', body: { password_id: '501', client_email: 'ext@example.com' } });
  assert.equal(r.status, 200);
  const days = (new Date(r.body.expiry.replace(' ', 'T') + 'Z') - Date.now()) / 86_400_000;
  assert.ok(days > 6.9 && days < 7.1, `got ${days}`);
});

function extZcql(share, pw = ALICE_PW) {
  return coreZcql([
    [/FROM PasswordShares WHERE token = '([a-f0-9]{64})'/, (q, m) => (m[1] === share.token ? [{ PasswordShares: share }] : [])],
    [/FROM Passwords WHERE ROWID = 501/, () => [{ Passwords: pw }]],
  ]);
}
const TOKEN = 'c'.repeat(64);
const future = new Date(Date.now() + 86_400_000).toISOString().slice(0, 19).replace('T', ' ');
const past = new Date(Date.now() - 86_400_000).toISOString().slice(0, 19).replace('T', ' ');

test('external open: correct passphrase releases only that password; wrong one is refused', async (t) => {
  const share = { ROWID: '800', token: TOKEN, share_type: 'external', password_id: '501', shared_with: 'ext@example.com', passphrase: await hashPassphrase('GOOD-PASS'), expiry: future, permissions: 'view', created_by: '101' };
  const h = loadFunction('cred_360_function', { users: USERS, zcql: extZcql(share) });
  t.after(h.close);
  const bad = await h.request('POST', '/api/shares/verify-passphrase', { body: { token: TOKEN, passphrase: 'WRONG' } });
  assert.equal(bad.status, 401);
  assert.ok(!bad.text.includes('alice-secret-1!'));
  const good = await h.request('POST', '/api/shares/verify-passphrase', { body: { token: TOKEN, passphrase: 'GOOD-PASS' } });
  assert.equal(good.status, 200, good.text);
  assert.equal(good.body.password.password, 'alice-secret-1!');
});

test('external open: expired link refused; locked after 5 wrong attempts', async (t) => {
  const expired = { ROWID: '801', token: TOKEN, share_type: 'external', password_id: '501', passphrase: await hashPassphrase('P'), expiry: past, permissions: 'view' };
  const h = loadFunction('cred_360_function', { users: USERS, zcql: extZcql(expired) });
  t.after(h.close);
  assert.equal((await h.request('POST', '/api/shares/verify-passphrase', { body: { token: TOKEN, passphrase: 'P' } })).status, 410);

  const live = { ...expired, expiry: future, passphrase: await hashPassphrase('RIGHT-ONE') };
  const h2 = loadFunction('cred_360_function', { users: USERS, zcql: extZcql(live) });
  t.after(h2.close);
  for (let i = 0; i < 5; i++) await h2.request('POST', '/api/shares/verify-passphrase', { body: { token: TOKEN, passphrase: 'nope' } });
  const locked = await h2.request('POST', '/api/shares/verify-passphrase', { body: { token: TOKEN, passphrase: 'RIGHT-ONE' } });
  assert.equal(locked.status, 429, 'even the right passphrase is refused while locked');
});

test('external open: a paused (inactive) password is not released', async (t) => {
  const share = { ROWID: '802', token: TOKEN, share_type: 'external', password_id: '501', passphrase: await hashPassphrase('OK-PASS'), expiry: future, permissions: 'view' };
  const h = loadFunction('cred_360_function', { users: USERS, zcql: extZcql(share, { ...ALICE_PW, is_active: 'false' }) });
  t.after(h.close);
  const r = await h.request('POST', '/api/shares/verify-passphrase', { body: { token: TOKEN, passphrase: 'OK-PASS' } });
  assert.equal(r.status, 404);
  assert.ok(!r.text.includes('alice-secret-1!'));
});

test('internal share links (no token) can never be opened as external links', async (t) => {
  const share = { ROWID: '803', token: TOKEN, share_type: 'user', password_id: '501', passphrase: '', expiry: future, permissions: 'view' };
  const h = loadFunction('cred_360_function', { users: USERS, zcql: extZcql(share) });
  t.after(h.close);
  const r = await h.request('POST', '/api/shares/verify-passphrase', { body: { token: TOKEN, passphrase: 'anything' } });
  assert.equal(r.status, 404);
});

// ── teams (people function) ────────────────────────────────────────────────

test("team shared passwords/folders/members are refused to non-members", async (t) => {
  const h = loadFunction('cred_360_people_function', { users: USERS, zcql: [
    [/SELECT ROWID FROM TeamMembers WHERE team_id = '(\d+)' AND user_id = '(\d+)'/, (q, m) => (m[1] === '60' && m[2] === '101' ? [{ TeamMembers: { ROWID: '1' } }] : [])],
    [/FROM PasswordShares WHERE shared_with = '60' AND share_type = 'team'/, () => [{ PasswordShares: { ROWID: '9', password_id: '502', share_type: 'team', shared_with: '60', permissions: 'view', created_by: '102' } }]],
    [/FROM Passwords WHERE ROWID IN/, () => [{ Passwords: BOB_PW }]],
  ] });
  t.after(h.close);
  for (const url of ['/api/teams/60/shared-passwords', '/api/teams/60/shared-folders', '/api/teams/60/members']) {
    const r = await h.request('GET', url, { as: 'carol' });
    assert.equal(r.status, 403, url);
  }
  const member = await h.request('GET', '/api/teams/60/shared-passwords', { as: 'alice' });
  assert.equal(member.status, 200);
  assert.equal(member.body.data[0].password, null, 'no secret in the list');
  assert.ok(!member.text.includes('bob-secret-2!'));
});

// ── chat visibility ────────────────────────────────────────────────────────

const JOINED = '2026-11-20 10:00:00';
function chatZcql() {
  return [
    [/SELECT ROWID, joined_time FROM TeamMembers WHERE team_id = '(\d+)' AND user_id = '(\d+)'/, (q, m) => {
      if (m[1] !== '60') return [];
      if (m[2] === '101') return [{ TeamMembers: { ROWID: '1', joined_time: JOINED } }];   // new member
      if (m[2] === '102') return [{ TeamMembers: { ROWID: '2', joined_time: null } }];     // legacy member
      return [];
    }],
    [/FROM TeamMessages WHERE ROWID = (\d+)/, (q, m) => (m[1] === '11'
      ? [{ TeamMessages: { ROWID: '11', team_id: '60', sender_id: '102', message: 'old', message_type: 'text', created_time: '2026-11-01 09:00:00' } }]
      : [])],
    [/FROM TeamMessages WHERE file_id = '(\d+)'/, () => [{ TeamMessages: { team_id: '60', sender_id: '102', file_name: 'a.png', message_type: 'image', created_time: '2026-11-01 09:00:00' } }]],
  ];
}

test('chat: a new member only gets messages from their join time; a non-member gets nothing', async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: chatZcql() });
  t.after(h.close);
  const r = await h.request('GET', '/api/teams/60/messages', { as: 'alice' });
  assert.equal(r.status, 200);
  const q = h.queries.find(x => /FROM TeamMessages WHERE team_id = '60'/.test(x));
  assert.ok(q.includes(`created_time >= '${JOINED}'`), 'boundary is in the query itself');

  h.reset();
  const legacy = await h.request('GET', '/api/teams/60/messages', { as: 'bob' });
  assert.equal(legacy.status, 200);
  assert.ok(!h.queries.find(x => /FROM TeamMessages WHERE team_id = '60'/.test(x)).includes('created_time >='), 'legacy members keep history');

  assert.equal((await h.request('GET', '/api/teams/60/messages', { as: 'carol' })).status, 403);
});

test('chat: messages and files from before joining cannot be reached by id', async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: chatZcql() });
  t.after(h.close);
  const ev = await h.request('POST', '/api/teams/60/messages/11/events', { as: 'alice', body: { op: 'react', e: '👍' } });
  assert.equal(ev.status, 404);
  const file = await h.request('GET', '/api/teams/files/999', { as: 'alice' });
  assert.equal(file.status, 404);
  const legacyFile = await h.request('GET', '/api/teams/files/999', { as: 'bob' });
  assert.equal(legacyFile.status, 200);
});

// ── bug reports ────────────────────────────────────────────────────────────

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0]);
const REPORT = { ROWID: '9100', bug_reference: 'BUG-1', title: 't', description: 'd', category: 'ui', severity: 'low', status: 'open', reported_by: '102', reporter_email: 'bob@test.local', screenshot_file_id: '777', created_time: '2026-11-24 10:00:00' };
function bugZcql() {
  return [
    [/FROM BugReports WHERE ROWID = (\d+)/, (q, m) => (m[1] === '9100' ? [{ BugReports: REPORT }] : [])],
    [/SELECT COUNT\(ROWID\) FROM BugReports/, () => [{ BugReports: { 'COUNT(ROWID)': '1' } }]],
    [/SELECT \* FROM BugReports/, () => [{ BugReports: REPORT }]],
  ];
}

test('bug reports: file with a real screenshot; fake images and empty reports are refused', async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: bugZcql() });
  t.after(h.close);
  const form = new FormData();
  form.append('title', 'Share button broken'); form.append('description', 'Nothing happens'); form.append('severity', 'critical');
  form.append('screenshot', new Blob([PNG], { type: 'image/png' }), 'shot.png');
  const ok = await h.request('POST', '/api/bug-reports', { as: 'alice', form });
  assert.equal(ok.status, 200, ok.text);
  assert.match(ok.body.data.bug_reference, /^BUG-\d{8}-[0-9A-F]{4}$/);
  assert.equal(ok.body.data.has_screenshot, true);
  const ins = h.writes.find(w => w.table === 'BugReports' && w.op === 'insertRow');
  assert.equal(ins.arg.reported_by, '101');
  assert.equal(ins.arg.status, 'open');
  // Stored in Stratus under bug/<numeric id>, and that id is what the row keeps.
  assert.match(ins.arg.screenshot_file_id, /^[0-9]{19}$/);
  assert.ok(h.writes.some(w => w.table === 'Stratus' && w.arg === `bug/${ins.arg.screenshot_file_id}`));

  const fake = new FormData();
  fake.append('title', 'x'); fake.append('description', 'y');
  fake.append('screenshot', new Blob([Buffer.from('<svg onload=alert(1)>')], { type: 'image/png' }), 'evil.png');
  assert.equal((await h.request('POST', '/api/bug-reports', { as: 'alice', form: fake })).status, 400);

  const empty = new FormData(); empty.append('title', ''); empty.append('description', 'y');
  assert.equal((await h.request('POST', '/api/bug-reports', { as: 'alice', form: empty })).status, 400);
});

test("bug reports: users see only their own; admin-only views and triage are enforced", async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: bugZcql() });
  t.after(h.close);
  const mine = await h.request('GET', '/api/bug-reports?scope=mine', { as: 'alice' });
  assert.equal(mine.status, 200);
  assert.ok(h.queries.some(q => /FROM BugReports WHERE reported_by = '101'/.test(q)), 'scoped to the caller in the query');
  assert.equal((await h.request('GET', '/api/bug-reports?scope=all', { as: 'alice' })).status, 403);
  assert.equal((await h.request('GET', '/api/bug-reports?scope=all', { as: 'admin' })).status, 200);

  // Someone else's report (Bob's) is invisible to Alice, screenshot included.
  assert.equal((await h.request('GET', '/api/bug-reports/9100/screenshot', { as: 'alice' })).status, 404);
  const shot = await h.request('GET', '/api/bug-reports/9100/screenshot', { as: 'bob' });
  assert.equal(shot.status, 200);
  assert.equal(shot.headers.get('content-type'), 'image/png');

  assert.equal((await h.request('PATCH', '/api/bug-reports/9100', { as: 'bob', body: { status: 'closed' } })).status, 403);
  assert.equal((await h.request('PATCH', '/api/bug-reports/9100', { as: 'admin', body: { status: 'bogus' } })).status, 400);
  const tri = await h.request('PATCH', '/api/bug-reports/9100', { as: 'admin', body: { status: 'resolved', resolution_notes: 'Fixed' } });
  assert.equal(tri.status, 200);
  assert.equal(tri.body.data.status, 'resolved');
});

// ── Quick Chat: direct conversations ───────────────────────────────────────

test('direct chat: only the two participants get in, admins included', async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: chatZcql() });
  t.after(h.close);
  assert.equal((await h.request('GET', '/api/teams/dm-101-102/messages', { as: 'alice' })).status, 200);
  assert.equal((await h.request('GET', '/api/teams/dm-101-102/messages', { as: 'bob' })).status, 200);
  assert.equal((await h.request('GET', '/api/teams/dm-101-102/messages', { as: 'carol' })).status, 403);
  assert.equal((await h.request('GET', '/api/teams/dm-101-102/messages', { as: 'admin' })).status, 403, 'no admin oversight of DMs');
  assert.equal((await h.request('GET', '/api/teams/dm-102-101/messages', { as: 'alice' })).status, 403, 'non-canonical key refused');
  assert.equal((await h.request('GET', '/api/teams/dm-101-999/messages', { as: 'alice' })).status, 403, 'unknown peer refused');
  assert.equal((await h.request('GET', `/api/teams/${encodeURIComponent("60' OR '1'='1")}/messages`, { as: 'alice' })).status, 400);
  const sent = await h.request('POST', '/api/teams/dm-101-102/messages', { as: 'alice', body: { message: 'hi bob' } });
  assert.equal(sent.status, 200);
  assert.equal(h.writes.find(w => w.table === 'TeamMessages').arg.team_id, 'dm-101-102');
});

test('conversation list: my teams respect the join boundary; DMs only where I am a participant', async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: [
    [/SELECT team_id, joined_time FROM TeamMembers WHERE user_id = '101'/, () => [{ TeamMembers: { team_id: '60', joined_time: JOINED } }]],
    [/SELECT ROWID, name, is_active FROM Teams/, () => [{ Teams: { ROWID: '60', name: 'Ops', is_active: true } }]],
    [/team_id IN \('60'\)/, () => [
      { TeamMessages: { team_id: '60', sender_id: '102', sender_name: 'Bob', message: 'after join', message_type: 'text', read_by: '102', created_time: '2026-11-21 09:00:00' } },
      { TeamMessages: { team_id: '60', sender_id: '102', sender_name: 'Bob', message: 'before join', message_type: 'text', read_by: '102', created_time: '2026-11-19 09:00:00' } },
    ]],
    [/team_id LIKE 'dm-101-\*'/, () => [
      { TeamMessages: { team_id: 'dm-101-102', sender_id: '101', sender_name: 'Alice', message: '{"o":"react","t":"1"}', message_type: 'evt', read_by: '101', created_time: '2026-11-22 10:00:00' } },
      { TeamMessages: { team_id: 'dm-101-102', sender_id: '102', sender_name: 'Bob', message: 'psst', message_type: 'text', read_by: '102', created_time: '2026-11-22 09:00:00' } },
      { TeamMessages: { team_id: 'dm-102-1101', sender_id: '102', sender_name: 'Bob', message: 'not yours', message_type: 'text', read_by: '102', created_time: '2026-11-23 09:00:00' } },
    ]],
  ] });
  t.after(h.close);
  const r = await h.request('GET', '/api/chat/conversations', { as: 'alice' });
  assert.equal(r.status, 200, r.text);
  const team = r.body.conversations.find(c => c.id === '60');
  assert.equal(team.unread, 1, 'pre-join message not counted');
  assert.equal(team.last.text, 'after join');
  const dms = r.body.conversations.filter(c => c.kind === 'dm');
  assert.deepEqual(dms.map(c => c.id), ['dm-101-102']);
  assert.equal(dms[0].last.text, 'psst', 'event rows are never shown as the last message');
  assert.ok(!r.text.includes('not yours') && !r.text.includes('before join'));
  assert.ok(r.body.people.every(p => p.user_id !== '101'));
});

// ── favourites ─────────────────────────────────────────────────────────────

test("favourites: starring needs view access; each user only sees and changes their own stars", async (t) => {
  const favs = [
    { ROWID: '801', user_id: '101', password_id: '501' },
    { ROWID: '802', user_id: '101', password_id: '502' }, // shared with alice (see coreZcql)
    { ROWID: '803', user_id: '102', password_id: '502' }, // bob's own star
  ];
  const h = loadFunction('cred_360_function', {
    users: USERS,
    zcql: coreZcql([
      [/FROM PasswordFavorites WHERE user_id = '(\d+)'/, (q, m) => favs.filter(f => f.user_id === m[1]).map(f => ({ PasswordFavorites: f }))],
      [/FROM Passwords WHERE ROWID IN \(([\d,]+)\)/, (q, m) => m[1].split(',').filter(id => pwById[id]).map(id => ({ Passwords: pwById[id] }))],
    ]),
  });
  t.after(h.close);

  const denied = await h.request('PUT', '/api/passwords/501/favorite', { as: 'carol', body: { favorite: true } });
  assert.equal(denied.status, 403, "can't star a password you cannot see");
  assert.equal(h.writes.length, 0);

  const list = await h.request('GET', '/api/passwords/favorites', { as: 'alice' });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.ids.sort(), ['501', '502']);
  assert.ok(!list.text.includes('alice-secret-1!') && !list.text.includes('bob-secret-2!'), 'no secrets in the favourites list');
  assert.ok(list.body.data.every(p => p.password === null));

  const carolList = await h.request('GET', '/api/passwords/favorites', { as: 'carol' });
  assert.deepEqual(carolList.body.ids, [], 'other users get nothing');

  h.reset();
  const off = await h.request('PUT', '/api/passwords/502/favorite', { as: 'alice', body: { favorite: false } });
  assert.equal(off.status, 200);
  assert.deepEqual(h.writes.map(w => [w.table, w.op, w.arg]), [['PasswordFavorites', 'deleteRows', ['802']]], "only alice's own row is removed, in one write");

  h.reset();
  const bobOn = await h.request('PUT', '/api/passwords/502/favorite', { as: 'bob', body: { favorite: true } });
  assert.equal(bobOn.status, 200);
  assert.equal(h.writes.length, 0, 'already starred: no duplicate row');

  const bad = await h.request('PUT', '/api/passwords/1%20OR%201=1/favorite', { as: 'alice', body: { favorite: true } });
  assert.equal(bad.status, 400);
});

test('favourites: a new star is stored for the signed-in user only', async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: coreZcql() });
  t.after(h.close);
  const on = await h.request('PUT', '/api/passwords/501/favorite', { as: 'alice', body: { favorite: true, user_id: '999' } });
  assert.equal(on.status, 200);
  const ins = h.writes.find(w => w.table === 'PasswordFavorites' && w.op === 'insertRow');
  assert.equal(ins.arg.user_id, '101');
  assert.equal(ins.arg.password_id, '501');
});

// ── breach check ───────────────────────────────────────────────────────────

test('breach check: only 5-character hash prefixes leave the server; counts come back, secrets never', async (t) => {
  const crypto = require('crypto');
  const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').toUpperCase();
  const leaked = sha('alice-secret-1!');
  const calls = [];
  const realFetch = global.fetch;
  global.fetch = async (url, opts) => {
    if (!String(url).includes('pwnedpasswords.com')) return realFetch(url, opts); // the harness's own requests
    calls.push(String(url));
    const prefix = String(url).split('/').pop();
    const body = prefix === leaked.slice(0, 5) ? `${leaked.slice(5)}:42\r\n0000000000000000000000000000000000A:0` : 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF:3';
    return { ok: true, status: 200, text: async () => body };
  };
  t.after(() => { global.fetch = realFetch; });

  const h = loadFunction('cred_360_function', { users: USERS, zcql: coreZcql() });
  t.after(h.close);
  const r = await h.request('POST', '/api/passwords/breach-check', { as: 'alice', body: {} });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.breached, { 501: 42 });
  assert.equal(r.body.checked, 1, "only the caller's own passwords are checked");
  assert.ok(calls.every(u => /\/range\/[0-9A-F]{5}$/.test(u)), 'only the 5-character prefix is sent');
  assert.ok(!calls.some(u => u.includes(leaked)), 'the full hash is never sent');
  assert.ok(!r.text.includes('alice-secret-1!'));
});

// ── chat @mentions ─────────────────────────────────────────────────────────

test('chat mentions: only current team members are notified, never the sender, never in DMs or view-once', async (t) => {
  const team60 = [/SELECT user_id FROM TeamMembers WHERE team_id = '60'/, () => [{ TeamMembers: { user_id: '101' } }, { TeamMembers: { user_id: '102' } }]];
  const teamName = [/SELECT name FROM Teams WHERE ROWID = 60/, () => [{ Teams: { name: 'Marketing' } }]];
  const h = loadFunction('cred_360_function', { users: USERS, zcql: [team60, teamName, ...chatZcql()] });
  t.after(h.close);
  const notes = () => h.writes.filter(w => w.table === 'Notification').flatMap(w => w.arg);

  // bob is a member; carol (103) is not; alice (101) is the sender; junk is dropped
  const r = await h.request('POST', '/api/teams/60/messages', { as: 'alice', body: { message: 'hi @Bob @Carol', mentions: ['102', '103', '101', '1 OR 1=1'] } });
  assert.equal(r.status, 200);
  assert.deepEqual(notes().map(n => n.user_id), ['102']);
  assert.equal(notes()[0].type, 'chat_mention');
  assert.match(notes()[0].message, /mentioned you in Marketing/);
  assert.deepEqual(r.body.notify_to, ['102']);

  h.reset();
  const all = await h.request('POST', '/api/teams/60/messages', { as: 'alice', body: { message: '@all standup now', mention_all: true } });
  assert.equal(all.status, 200);
  assert.deepEqual(notes().map(n => n.user_id), ['102'], '@all reaches every member except the sender');
  assert.equal(notes()[0].type, 'chat_mention_all');

  h.reset();
  await h.request('POST', '/api/teams/60/messages', { as: 'alice', body: { message: 'secret @Bob', once: true, mentions: ['102'] } });
  assert.equal(notes().length, 0, 'view-once text never goes into a notification');

  h.reset();
  const outsider = await h.request('POST', '/api/teams/60/messages', { as: 'carol', body: { message: '@all', mention_all: true } });
  assert.equal(outsider.status, 403);
  assert.equal(notes().length, 0);
});

// ── received shares ────────────────────────────────────────────────────────

test("received shares: only the caller's own shares are queried (never the whole table), paged, no secrets", async (t) => {
  const h = loadFunction('cred_360_function', {
    users: USERS,
    zcql: coreZcql([
      [/SELECT team_id FROM TeamMembers WHERE user_id = '101'/, () => [{ TeamMembers: { team_id: '60' } }]],
      [/FROM PasswordShares WHERE share_type = 'user' AND shared_with = 'alice@test\.local'/, (q) => (/LIMIT 0,/.test(q)
        ? [{ PasswordShares: { ROWID: '700', password_id: '502', share_type: 'user', shared_with: 'alice@test.local', permissions: 'view', expiry: null, is_viewed: 'false', created_by: '102' } }]
        : [])],
      [/FROM PasswordShares WHERE share_type = 'team' AND shared_with IN \('60'\)/, () => []],
      [/FROM Passwords WHERE ROWID IN \(502\)/, () => [{ Passwords: BOB_PW }]],
    ]),
  });
  t.after(h.close);
  const r = await h.request('GET', '/api/shares/received', { as: 'alice' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.map(s => s.password_id), ['502']);
  assert.equal(r.body.data[0].password, null);
  assert.ok(!r.text.includes('bob-secret-2!'));
  assert.ok(!h.queries.some(q => /FROM PasswordShares WHERE share_type IN \('user','team'\)\s*$/.test(q)), 'no full-table scan');
  assert.ok(h.queries.some(q => /shared_with = 'alice@test\.local'.*LIMIT 0, 300/.test(q)), 'paged');
  await new Promise(res => setImmediate(res));
  assert.ok(h.writes.some(w => w.table === 'PasswordShares' && w.op === 'updateRows'), 'mark-viewed is one bulk write');
});

// ── extras / people hardening ──────────────────────────────────────────────

test('manual external user: a bad e-mail never reaches a query or the table', async (t) => {
  const h = loadFunction('cred_360_extras_function', { users: USERS, zcql: [] });
  t.after(h.close);
  const bad = await h.request('POST', '/api/external-users/manual', { as: 'alice', body: { email: "x' OR '1'='1@evil.com" } });
  assert.equal(bad.status, 400);
  assert.equal(h.queries.length, 0);
  assert.equal(h.writes.filter(w => w.table === 'ExternalUsers').length, 0);
  const ok = await h.request('POST', '/api/external-users/manual', { as: 'alice', body: { email: 'Client@Acme.example', name: 'x'.repeat(500) } });
  assert.equal(ok.status, 200);
  const ins = h.writes.find(w => w.table === 'ExternalUsers' && w.op === 'insertRow');
  assert.equal(ins.arg.email, 'client@acme.example');
  assert.equal(ins.arg.name.length, 200);
});

test('search: non-admins only find teams they belong to', async (t) => {
  const h = loadFunction('cred_360_extras_function', {
    users: USERS,
    zcql: [
      [/SELECT team_id FROM TeamMembers WHERE user_id = '101'/, () => [{ TeamMembers: { team_id: '60' } }]],
      [/FROM Teams WHERE ROWID IN \(60\)/, () => [{ Teams: { ROWID: '60', name: 'Marketing ops', description: '' } }]],
      [/FROM Teams ORDER BY ROWID/, () => [{ Teams: { ROWID: '60', name: 'Marketing ops' } }, { Teams: { ROWID: '61', name: 'Marketing secret' } }]],
    ],
  });
  t.after(h.close);
  const r = await h.request('GET', '/api/search?q=marketing', { as: 'alice' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.teams.map(x => x.ROWID), ['60']);
  assert.ok(!h.queries.some(q => /FROM Teams ORDER BY ROWID/.test(q)), 'non-admins never read the whole Teams table');
  const a = await h.request('GET', '/api/search?q=marketing', { as: 'admin' });
  assert.equal(a.body.data.teams.length, 2, 'admins search every team');
});

test('activity-log bulk delete: bounded, digits only, ownership checked in one query', async (t) => {
  const h = loadFunction('cred_360_people_function', {
    users: USERS,
    zcql: [[/FROM ActivityLogs WHERE user_email = 'alice@test\.local' AND ROWID IN \(([\d,]+)\)/, (q, m) => m[1].split(',').filter(id => id !== '9').map(id => ({ ActivityLogs: { ROWID: id } }))]],
  });
  t.after(h.close);
  assert.equal((await h.request('POST', '/api/activity-logs/bulk-delete', { as: 'alice', body: { ids: ['1 OR 1=1'] } })).status, 400);
  assert.equal((await h.request('POST', '/api/activity-logs/bulk-delete', { as: 'alice', body: { ids: Array.from({ length: 301 }, (_, i) => String(i + 1)) } })).status, 400);
  assert.equal((await h.request('POST', '/api/activity-logs/bulk-delete', { as: 'alice', body: { ids: ['5', '9'] } })).status, 403, "someone else's row");
  assert.equal(h.writes.length, 0);
  const ok = await h.request('POST', '/api/activity-logs/bulk-delete', { as: 'alice', body: { ids: ['5', '6'] } });
  assert.equal(ok.status, 200);
});

test('expiry cron: paged, no secrets loaded, boolean is_expired is respected, bulk update', async (t) => {
  const today = new Date();
  const fmt = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
  const past = fmt(new Date(today.getTime() - 2 * 86400000));
  const h = loadFunction('cred_360_extras_function', {
    users: USERS,
    zcql: [[/FROM Passwords WHERE expiry_date != ''/, (q) => (/LIMIT 0,/.test(q) ? [
      { Passwords: { ROWID: '1', name: 'A', owner_id: '101', expiry_date: past, is_expired: true } },     // already handled (boolean)
      { Passwords: { ROWID: '2', name: 'B', owner_id: '101', expiry_date: past, is_expired: 'true' } },   // already handled (string)
      { Passwords: { ROWID: '3', name: 'C', owner_id: '101', expiry_date: past, is_expired: false } },    // newly expired
    ] : [])]],
  });
  t.after(h.close);
  const r = await h.request('POST', '/api/cron/check-expiry', { as: 'admin', body: {} });
  assert.equal(r.status, 200);
  const q = h.queries.find(x => /FROM Passwords WHERE expiry_date/.test(x));
  assert.ok(!/SELECT \*/.test(q) && !/password,/.test(q), 'no secrets loaded');
  const upd = h.writes.filter(w => w.table === 'Passwords');
  assert.equal(upd.length, 1);
  assert.equal(upd[0].op, 'updateRows');
  assert.deepEqual(upd[0].arg.map(x => x.ROWID), ['3']);
  assert.equal(h.mails.length, 1, 'only the newly expired password is mailed');
});

test('notify: teams expanded in one query, one bulk insert, actor skipped, direct wording wins', async () => {
  const { notify } = require('../shared-utils/helpers');
  const queries = [], inserts = [];
  const app = {
    zcql: () => ({ executeZCQLQuery: async (q) => { queries.push(q); return /LIMIT 0,/.test(q) ? [{ TeamMembers: { user_id: '101' } }, { TeamMembers: { user_id: '102' } }, { TeamMembers: { user_id: '103' } }] : []; } }),
    datastore: () => ({ table: () => ({ insertRows: async (rows) => { inserts.push(rows); return rows; } }) }),
  };
  const ids = await notify(app, { event_type: 'password_shared', actor_id: '101', title: 'T' },
    [{ type: 'team', id: '60' }, { type: 'team', id: '61' }, { type: 'user', id: '102' }, { type: 'user', id: '101' }]);
  assert.deepEqual(ids.sort(), ['102', '103']);
  assert.equal(queries.filter(q => /TeamMembers/.test(q)).length, 1, 'both teams expanded in one query');
  assert.equal(inserts.length, 1, 'one bulk insert');
  const scope = Object.fromEntries(inserts[0].map(r => [r.user_id, JSON.parse(r.message).scope]));
  assert.deepEqual(scope, { 102: 'you', 103: 'team' });
});

// ── access checks (permissions.js) ─────────────────────────────────────────

function permApp({ folders, shares, teams = [] }) {
  const queries = [];
  return {
    queries,
    zcql: () => ({
      executeZCQLQuery: async (q) => {
        queries.push(q);
        let m;
        if ((m = /SELECT team_id FROM TeamMembers WHERE user_id = '(\d+)'/.exec(q))) return teams.map(t => ({ TeamMembers: { team_id: t } }));
        if ((m = /FROM Folders WHERE ROWID = (\d+)/.exec(q))) return folders[m[1]] ? [{ Folders: { ROWID: m[1], ...folders[m[1]] } }] : [];
        if (/FROM PasswordShares WHERE share_type = 'folder' AND password_id IN \(([^)]*)\)/.test(q)) {
          const ids = /password_id IN \(([^)]*)\)/.exec(q)[1].split(',').map(x => x.replace(/'/g, ''));
          return shares.filter(s => s.share_type === 'folder' && ids.includes(s.password_id) && q.includes(`'${s.shared_with}'`)).map(s => ({ PasswordShares: s }));
        }
        if ((m = /FROM PasswordShares WHERE password_id = '(\d+)' AND share_type IN \('user','team'\)/.exec(q))) {
          return shares.filter(s => ['user', 'team'].includes(s.share_type) && s.password_id === m[1] && q.includes(`'${s.shared_with}'`)).map(s => ({ PasswordShares: s }));
        }
        return [];
      },
    }),
  };
}

test('access: folder shares cover nested folders via the ancestor chain, in a few queries', async () => {
  const { userCanOnPassword, userCanOnFolder } = require('../shared-utils/permissions');
  const carol = USERS.find(u => u.key === 'carol').user;
  const folders = { 1: { parent_folder_id: '', is_active: true }, 2: { parent_folder_id: '1', is_active: true }, 3: { parent_folder_id: '2', is_active: true } };
  const pw = { ROWID: '900', owner_id: '101', folder_id: '3', is_active: true };
  const later = '2099-01-01 00:00:00';

  let app = permApp({ folders, shares: [{ share_type: 'folder', password_id: '1', shared_with: 'carol@test.local', permissions: 'view,edit', expiry: later }] });
  assert.equal(await userCanOnPassword(app, carol, pw, 'edit'), true, 'share on the top folder covers a password two levels down');
  assert.ok(app.queries.length <= 6, `few queries (got ${app.queries.length})`);
  assert.equal(await userCanOnPassword(app, carol, pw, 'delete'), false, 'permission not granted');
  assert.equal(await userCanOnFolder(app, carol, { ROWID: '3', owner_id: '101', is_active: true }, 'edit'), true);

  app = permApp({ folders: { ...folders, 1: { parent_folder_id: '', is_active: false } }, shares: [{ share_type: 'folder', password_id: '1', shared_with: 'carol@test.local', permissions: 'view,edit', expiry: null }] });
  assert.equal(await userCanOnPassword(app, carol, pw, 'view'), false, 'a deactivated shared folder blocks access');
  assert.equal(await userCanOnFolder(app, carol, { ROWID: '3', owner_id: '101', is_active: true }, 'view'), false, '...for sub-folders too');

  app = permApp({ folders, shares: [{ share_type: 'folder', password_id: '1', shared_with: 'carol@test.local', permissions: 'view', expiry: '2000-01-01 00:00:00' }] });
  assert.equal(await userCanOnPassword(app, carol, pw, 'view'), false, 'expired share');

  app = permApp({ folders, teams: ['60'], shares: [{ share_type: 'team', password_id: '900', shared_with: '60', permissions: 'view', expiry: null }] });
  assert.equal(await userCanOnPassword(app, carol, pw, 'view'), true, 'direct team share');
  assert.equal(await userCanOnPassword(app, carol, { ...pw, is_active: 'false' }, 'view'), false, 'paused password');

  app = permApp({ folders: { 3: { parent_folder_id: '4', is_active: true }, 4: { parent_folder_id: '3', is_active: true } }, shares: [] });
  assert.equal(await userCanOnPassword(app, carol, pw, 'view'), false, 'a folder loop terminates');

  const failing = { zcql: () => ({ executeZCQLQuery: async () => { throw new Error('down'); } }) };
  assert.equal(await userCanOnPassword(failing, carol, pw, 'view'), false, 'errors deny');
  assert.equal(await userCanOnPassword(failing, { user_id: '101' }, pw, 'view'), true, 'owner needs no lookup');
});

test('chat pages: events never take a real message\'s place; their events come from the same window', async (t) => {
  const msg = (id, ts, type = 'text') => ({ TeamMessages: { ROWID: id, team_id: '60', sender_id: '102', message: type === 'evt' ? '{"o":"react","t":"1","e":"x"}' : 'hi', message_type: type, created_time: ts, read_by: '102' } });
  const h = loadFunction('cred_360_function', {
    users: USERS,
    zcql: [
      [/FROM TeamMessages WHERE team_id = '60' AND message_type != 'evt'.* LIMIT 3$/, () => [msg('3', '2026-11-03 10:00:00'), msg('2', '2026-11-02 10:00:00'), msg('1', '2026-11-01 10:00:00')]],
      [/FROM TeamMessages WHERE team_id = '60' AND message_type = 'evt'/, (q) => (/LIMIT 0,/.test(q) ? [msg('9', '2026-11-02 12:00:00', 'evt')] : [])],
      ...chatZcql(),
    ],
  });
  t.after(h.close);
  const r = await h.request('GET', '/api/teams/60/messages?limit=2', { as: 'bob' });
  assert.equal(r.status, 200);
  assert.equal(r.body.has_more, true);
  assert.deepEqual(r.body.data.filter(m => m.message_type !== 'evt').map(m => m.ROWID), ['2', '3'], 'a full page of real messages');
  assert.ok(r.body.data.some(m => m.ROWID === '9'), 'events in the window are included');
  const evq = h.queries.find(q => /message_type = 'evt'/.test(q));
  assert.ok(evq.includes("created_time >= '2026-11-02 10:00:00'"), 'events from the oldest message on the page onwards');
});

test('conversation list: no event rows, no OR across conversations, paged', async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: chatZcql() });
  t.after(h.close);
  const r = await h.request('GET', '/api/chat/conversations', { as: 'alice' });
  assert.equal(r.status, 200);
  const dm = h.queries.filter(q => /team_id LIKE 'dm-/.test(q));
  assert.equal(dm.length, 2);
  assert.ok(dm.every(q => /message_type != 'evt'/.test(q) && !/ OR /.test(q) && /LIMIT 0, 300/.test(q)));
});

test("teams list: non-admins read only their own teams by id; admins page through all", async (t) => {
  const h = loadFunction('cred_360_people_function', {
    users: USERS,
    zcql: [
      [/SELECT team_id FROM TeamMembers WHERE user_id = '101'/, (q) => (/LIMIT 0,/.test(q) ? [{ TeamMembers: { team_id: '60' } }] : [])],
      [/FROM Teams WHERE ROWID IN \(60\)/, () => [{ Teams: { ROWID: '60', name: 'Mine', created_by: '101' } }]],
      [/FROM Teams ORDER BY ROWID DESC/, (q) => (/LIMIT 0,/.test(q) ? [{ Teams: { ROWID: '60', name: 'Mine' } }, { Teams: { ROWID: '61', name: 'Other' } }] : [])],
    ],
  });
  t.after(h.close);
  const r = await h.request('GET', '/api/teams', { as: 'alice' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.map(x => x.ROWID), ['60']);
  assert.ok(!h.queries.some(q => /FROM Teams ORDER BY/.test(q)), 'no whole-table read for non-admins');
  const a = await h.request('GET', '/api/teams', { as: 'admin' });
  assert.equal(a.body.data.length, 2);
});

test('view-once: a failed check refuses (fail closed); a request that loses a race is refused and cleans up', async (t) => {
  const once = { TeamMessages: { ROWID: '12', team_id: '60', sender_id: '101', message: '{"x":"secret note"}', message_type: 'once', created_time: '2026-11-20 09:00:00' } };
  let mode = 'error';
  const h = loadFunction('cred_360_function', {
    users: USERS,
    zcql: [
      [/FROM TeamMessages WHERE ROWID = 12/, () => [once]],
      [/message LIKE '\{"o":"viewed"/, (q) => {
        if (mode === 'error') throw new Error('Data Store down');
        if (/LIMIT 1$/.test(q)) return [];                                                       // not viewed yet
        return [{ TeamMessages: { ROWID: '50', created_time: '2026-11-20 10:00:00' } },          // someone else's earlier row
          { TeamMessages: { ROWID: '9001', created_time: '2026-11-20 10:00:01' } }];
      }],
      ...chatZcql(),
    ],
  });
  t.after(h.close);
  const down = await h.request('POST', '/api/teams/60/messages/12/reveal', { as: 'bob', body: {} });
  assert.equal(down.status, 503);
  assert.ok(!down.text.includes('secret note'));

  mode = 'race'; h.reset();
  const lost = await h.request('POST', '/api/teams/60/messages/12/reveal', { as: 'bob', body: {} });
  assert.equal(lost.status, 410);
  assert.ok(!lost.text.includes('secret note'));
  assert.ok(h.writes.some(w => w.table === 'TeamMessages' && w.op === 'deleteRow'), 'the losing request removes its own row');
});

test('folder delete: whole tree, paged, bulk deletes, favourites cleared, one batched notification', async (t) => {
  const h = loadFunction('cred_360_function', {
    users: USERS,
    zcql: [
      [/FROM Folders WHERE ROWID = '70'/, () => [{ Folders: { ROWID: '70', name: 'Ops', owner_id: '101', is_active: true } }]],
      [/FROM Folders WHERE parent_folder_id IN \(70\)/, (q) => (/LIMIT 0,/.test(q) ? [{ Folders: { ROWID: '71' } }] : [])],
      [/FROM PasswordShares WHERE share_type = 'folder' AND password_id = '70'/, (q) => (/LIMIT 0,/.test(q)
        ? [{ PasswordShares: { shared_with: 'bob@test.local', expiry: null } }, { PasswordShares: { shared_with: '60', expiry: null } }] : [])],
      [/SELECT user_id FROM TeamMembers WHERE team_id IN \('60'\)/, (q) => (/LIMIT 0,/.test(q) ? [{ TeamMembers: { user_id: '103' } }] : [])],
      [/FROM Passwords WHERE folder_id IN \((70,71|71,70)\)/, (q) => (/LIMIT 0,/.test(q) ? [{ Passwords: { ROWID: '801' } }, { Passwords: { ROWID: '802' } }] : [])],
    ],
  });
  t.after(h.close);
  const r = await h.request('DELETE', '/api/folders/70', { as: 'alice' });
  assert.equal(r.status, 200);
  assert.equal(r.body.deleted_folders, 2);
  assert.deepEqual(r.body.notify_to.sort(), ['102', '103']);
  const ops = h.writes.map(w => `${w.table}:${w.op}`);
  assert.ok(ops.includes('Passwords:deleteRows') && ops.includes('Folders:deleteRows'));
  assert.ok(!ops.includes('Passwords:deleteRow'), 'no per-row deletes');
  assert.equal(h.writes.filter(w => w.table === 'Notification').length, 1, 'one bulk notification write');
  await new Promise(res => setImmediate(res));
  assert.ok(h.queries.some(q => /DELETE FROM PasswordFavorites WHERE password_id IN \('801','802'\)/.test(q)), 'favourites purged');
});

test('stratus storage: profile images need sign-in; the File Store migration is admin-only', async (t) => {
  const h = loadFunction('cred_360_function', { users: USERS, zcql: [[/FROM Users WHERE user_id/, () => []]] });
  t.after(h.close);
  const form = new FormData();
  form.append('file', new Blob([PNG], { type: 'image/png' }), 'me.png');
  const up = await h.request('POST', '/api/profile/upload', { as: 'alice', form });
  assert.equal(up.status, 200, up.text);
  assert.match(up.body.fileId, /^[0-9]{19}$/);
  assert.ok(h.writes.some(w => w.table === 'Stratus' && w.arg === `profile/${up.body.fileId}`));

  assert.equal((await h.request('GET', `/api/profile/image/${up.body.fileId}`)).status, 401);
  const img = await h.request('GET', `/api/profile/image/${up.body.fileId}`, { as: 'bob' });
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  // Not in Stratus yet: falls back to the legacy File Store copy.
  assert.equal((await h.request('GET', '/api/profile/image/46135000000099999', { as: 'bob' })).status, 200);

  assert.equal((await h.request('POST', '/api/admin/storage/migrate', { as: 'alice' })).status, 403);
  assert.equal((await h.request('POST', '/api/admin/storage/migrate')).status, 401);
});
