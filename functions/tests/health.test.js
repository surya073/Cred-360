'use strict';

// Vault health tests. Run from functions/:
//   node --test --test-force-exit tests/security.test.js tests/accessRequests.test.js tests/health.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { loadFunction, USERS } = require('./harness');

process.env.ENCRYPTION_KEY = 'ab'.repeat(32);
const { encrypt } = require('../shared-utils/encryption');
const { computeHealth } = require('../cred_360_function/health');

const NOW = Date.parse('2026-06-01T00:00:00Z');
const recent = '2026-05-01 10:00:00';

test('computeHealth: flags weak, reused, old, expired, breached and plaintext; scores average per password', () => {
  const rows = [
    { ROWID: '1', name: 'Strong', password: encrypt('Str0ng!Passw0rd#1'), created_time: recent },
    { ROWID: '2', name: 'Weak', password: encrypt('abc'), created_time: recent },
    { ROWID: '3', name: 'Reuse A', password: encrypt('Sh@red-Secret-99'), created_time: recent },
    { ROWID: '4', name: 'Reuse B', password: encrypt('Sh@red-Secret-99'), created_time: recent },
    { ROWID: '5', name: 'Old', password: encrypt('An0ther!Strong#Pw'), created_time: '2024-01-01 00:00:00' },
    { ROWID: '6', name: 'Changed', password: encrypt('Fresh!Strong#Pw22'), created_time: '2020-01-01 00:00:00', password_changed_time: recent },
    { ROWID: '7', name: 'Expired', password: encrypt('Exp!red#Strong12'), created_time: recent, expiry_date: '2026-01-01 00:00:00' },
    { ROWID: '8', name: 'Pwned', password: encrypt('Pwn3d!Strong#Pw1'), created_time: recent, breach_count: '12' },
    { ROWID: '9', name: 'Legacy', password: 'Legacy!Plain#Pw12', created_time: recent },
    { ROWID: '10', name: 'Empty', password: '', created_time: recent },
  ];
  const h = computeHealth(rows, NOW);
  const by = Object.fromEntries(h.items.map(i => [i.id, i]));
  assert.deepEqual(by['1'].issues, []);
  assert.equal(by['1'].score, 100);
  assert.deepEqual(by['2'].issues, ['weak']);
  assert.ok(by['3'].issues.includes('reused') && by['4'].issues.includes('reused'));
  assert.equal(by['3'].reuse_group, by['4'].reuse_group);
  assert.deepEqual(by['5'].issues, ['old']);
  assert.deepEqual(by['6'].issues, [], 'a recent change resets the age');
  assert.deepEqual(by['7'].issues, ['expired']);
  assert.deepEqual(by['8'].issues, ['breached']);
  assert.deepEqual(by['9'].issues, ['unencrypted']);
  assert.equal(by['10'].has_password, false);
  assert.equal(h.counts.empty, 1);
  assert.equal(h.assessed, 9);
  assert.equal(h.counts.reused, 2);
  assert.equal(h.reuse_groups, 1);
  const expected = Math.round(h.items.filter(i => i.has_password).reduce((s, i) => s + i.score, 0) / 9);
  assert.equal(h.score, expected);
  assert.ok(h.score < 100 && h.score > 0);

  const json = JSON.stringify(h);
  for (const secret of ['abc"', 'Sh@red-Secret-99', 'Legacy!Plain#Pw12', 'Str0ng!Passw0rd#1']) {
    assert.ok(!json.includes(secret), `no secret in the result: ${secret}`);
  }
  const shaOfShared = crypto.createHash('sha256').update('Sh@red-Secret-99').digest('hex');
  assert.ok(!json.includes(shaOfShared), 'no hash of a secret either');

  assert.equal(computeHealth([], NOW).score, 100, 'an empty vault is healthy');
});

const OWN = {
  501: { ROWID: '501', name: 'Alice GitHub', owner_id: '101', folder_id: '', is_active: true, password: encrypt('alice-secret-1!'), created_time: recent },
  502: { ROWID: '502', name: 'Alice Legacy', owner_id: '101', folder_id: '', is_active: true, password: 'plain-old-pass', created_time: recent },
  503: { ROWID: '503', name: 'Bob Legacy', owner_id: '102', folder_id: '', is_active: true, password: 'bob-plain-pass', created_time: recent },
};

function healthZcql() {
  return [
    [/FROM Passwords WHERE owner_id = '(\d+)'/, (q, m) => (/LIMIT 0,/.test(q) ? Object.values(OWN).filter(p => p.owner_id === m[1]).map(p => ({ Passwords: { ...p } })) : [])],
    [/FROM Passwords WHERE ROWID = '?(\d+)'?/, (q, m) => (OWN[m[1]] ? [{ Passwords: { ...OWN[m[1]] } }] : [])],
  ];
}
const load = () => loadFunction('cred_360_function', { users: USERS, zcql: healthZcql() });

test('GET /api/passwords/health: only my rows, no secrets, legacy plaintext flagged', async (t) => {
  const h = load();
  t.after(h.close);
  const r = await h.request('GET', '/api/passwords/health', { as: 'alice' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.items.map(i => i.id).sort(), ['501', '502']);
  assert.ok(h.queries.filter(q => q.includes('FROM Passwords')).every(q => /owner_id = '101'/.test(q)));
  assert.ok(!r.text.includes('alice-secret-1!') && !r.text.includes('plain-old-pass'));
  assert.equal(r.body.counts.unencrypted, 1);
  assert.ok(r.body.items.every(i => !('password' in i)));
});

test('encrypt-legacy: re-encrypts only my plaintext rows', async (t) => {
  const h = load();
  t.after(h.close);
  const r = await h.request('POST', '/api/passwords/health/encrypt-legacy', { as: 'alice', body: {} });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.encrypted, 1);
  const ups = h.writes.filter(w => w.table === 'Passwords' && w.op === 'updateRows').flatMap(w => w.arg);
  assert.deepEqual(ups.map(u => u.ROWID), ['502']);
  assert.match(ups[0].password, /^[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
  assert.ok(!r.text.includes('plain-old-pass'));
});

test('editing the secret restarts its age and clears the old breach result', async (t) => {
  const h = load();
  t.after(h.close);
  const r = await h.request('PUT', '/api/passwords/501', { as: 'alice', body: { name: 'Alice GitHub', password: 'N3w!Secret#Value' } });
  assert.equal(r.status, 200, r.text);
  const upd = h.writes.find(w => w.table === 'Passwords' && w.op === 'updateRow').arg;
  assert.ok(upd.password_changed_time, 'change time set');
  assert.equal(upd.breach_count, 0);

  h.reset();
  const keep = await h.request('PUT', '/api/passwords/501', { as: 'alice', body: { name: 'Renamed' } });
  assert.equal(keep.status, 200, keep.text);
  const upd2 = h.writes.find(w => w.table === 'Passwords' && w.op === 'updateRow').arg;
  assert.ok(!('password_changed_time' in upd2), 'renaming keeps the age');
});

test('breach-check stores the count on each checked row (k-anonymity prefix only)', async (t) => {
  const h = load();
  t.after(h.close);
  const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').toUpperCase();
  const pwned = sha('plain-old-pass');
  const sent = [];
  const realFetch = global.fetch;
  global.fetch = async (url, opts) => {
    if (!String(url).includes('pwnedpasswords')) return realFetch(url, opts); // the harness's own requests
    sent.push(String(url));
    const prefix = String(url).slice(-5);
    return { ok: true, text: async () => (prefix === pwned.slice(0, 5) ? `${pwned.slice(5)}:42\nAAAA:0\n` : 'AAAA:0\n') };
  };
  t.after(() => { global.fetch = realFetch; });
  const r = await h.request('POST', '/api/passwords/breach-check', { as: 'alice', body: {} });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.breached, { 502: 42 });
  assert.ok(sent.every(u => /\/range\/[0-9A-F]{5}$/.test(u)), 'only 5-char prefixes leave the server');
  const ups = h.writes.filter(w => w.table === 'Passwords' && w.op === 'updateRows').flatMap(w => w.arg);
  assert.deepEqual(Object.fromEntries(ups.map(u => [u.ROWID, u.breach_count])), { 501: 0, 502: 42 });
  assert.ok(ups.every(u => u.breach_checked_time));
});
