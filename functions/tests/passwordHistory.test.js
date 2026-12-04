'use strict';

// Password history tests. Run from functions/:
//   node --test --test-force-exit tests/security.test.js tests/accessRequests.test.js tests/health.test.js tests/passwordHistory.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadFunction, USERS } = require('./harness');

process.env.ENCRYPTION_KEY = 'ab'.repeat(32);
const { encrypt, decrypt } = require('../shared-utils/encryption');

const GCM = /^[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/;
const PW = {
  501: { ROWID: '501', name: 'Alice GitHub', owner_id: '101', folder_id: '', is_active: true, password: encrypt('current-Secret-1!'), created_time: '2026-01-01 00:00:00' },
  503: { ROWID: '503', name: 'Alice Legacy', owner_id: '101', folder_id: '', is_active: true, password: 'legacy-plain-Pw1', created_time: '2026-01-01 00:00:00' },
};
const HIST = {
  701: { ROWID: '701', password_id: '501', password: encrypt('older-Secret-0!'), changed_by: '101', changed_time: '2026-03-01 10:00:00', source: 'edit' },
  702: { ROWID: '702', password_id: '501', password: encrypt('current-Secret-1!'), changed_by: '102', changed_time: '2026-02-01 10:00:00', source: 'edit' },
};

// shares: { 'carol@test.local': 'view' | 'view,edit' } on password 501
function zcql({ shares = {}, history = Object.values(HIST) } = {}) {
  return [
    [/FROM PasswordHistory WHERE ROWID = '(\d+)' AND password_id = '(\d+)'/, (q, m) => history.filter(h => h.ROWID === m[1] && h.password_id === m[2]).map(h => ({ PasswordHistory: h }))],
    [/FROM PasswordHistory WHERE password_id = '(\d+)'/, (q, m) => history.filter(h => h.password_id === m[1]).sort((a, b) => b.changed_time.localeCompare(a.changed_time)).map(h => ({ PasswordHistory: h }))],
    [/FROM PasswordShares WHERE password_id = '(\d+)' AND share_type IN \('user','team'\)/, (q) => Object.entries(shares).filter(([email]) => q.includes(email)).map(([, perms]) => ({ PasswordShares: { permissions: perms, expiry: null } }))],
    [/FROM Passwords WHERE ROWID = '?(\d+)'?/, (q, m) => (PW[m[1]] ? [{ Passwords: { ...PW[m[1]] } }] : [])],
  ];
}
const load = (opts) => loadFunction('cred_360_function', { users: USERS, zcql: zcql(opts) });
const writes = (h, table, op) => h.writes.filter(w => w.table === table && (!op || w.op === op));

test('editing the secret saves the old one (encrypted) to history; same secret or rename does not', async (t) => {
  const h = load();
  t.after(h.close);
  const r = await h.request('PUT', '/api/passwords/501', { as: 'alice', body: { name: 'Alice GitHub', password: 'brand-New-Secret-2!' } });
  assert.equal(r.status, 200, r.text);
  const ins = writes(h, 'PasswordHistory', 'insertRow')[0].arg;
  assert.equal(ins.password_id, '501');
  assert.match(ins.password, GCM);
  assert.equal(decrypt(ins.password), 'current-Secret-1!');
  assert.equal(ins.changed_by, '101');

  h.reset();
  await h.request('PUT', '/api/passwords/501', { as: 'alice', body: { name: 'Alice GitHub', password: 'current-Secret-1!' } });
  await h.request('PUT', '/api/passwords/501', { as: 'alice', body: { name: 'Renamed' } });
  assert.equal(writes(h, 'PasswordHistory').length, 0);
  assert.ok(writes(h, 'Passwords', 'updateRow').every(w => !('password' in w.arg)), 'unchanged secret is not rewritten');
});

test('legacy plaintext is encrypted when it goes into history', async (t) => {
  const h = load();
  t.after(h.close);
  await h.request('PUT', '/api/passwords/503', { as: 'alice', body: { name: 'Alice Legacy', password: 'New-Value-xyz-9!' } });
  const ins = writes(h, 'PasswordHistory', 'insertRow')[0].arg;
  assert.match(ins.password, GCM);
  assert.equal(decrypt(ins.password), 'legacy-plain-Pw1');
});

test('history keeps only the newest 10 entries', async (t) => {
  const many = Array.from({ length: 12 }, (_, i) => ({
    ROWID: String(900 + i), password_id: '501', password: encrypt(`v${i}`), changed_by: '101',
    changed_time: `2026-04-${String(10 + i).padStart(2, '0')} 00:00:00`, source: 'edit',
  }));
  const h = load({ history: many });
  t.after(h.close);
  await h.request('PUT', '/api/passwords/501', { as: 'alice', body: { name: 'Alice GitHub', password: 'Another-Secret-3!' } });
  const del = writes(h, 'PasswordHistory', 'deleteRows')[0].arg;
  assert.deepEqual(del, ['901', '900'], 'the two oldest go');
});

test('list: editors see dates and names, never secrets; viewers and strangers get 404', async (t) => {
  const h = load({ shares: { 'carol@test.local': 'view,edit', 'bob@test.local': 'view' } });
  t.after(h.close);
  const r = await h.request('GET', '/api/passwords/501/history', { as: 'carol' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.data.map(d => d.ROWID), ['701', '702']);
  assert.ok(!r.text.includes('older-Secret-0!') && !r.text.includes('current-Secret-1!'));
  assert.ok(!r.body.data.some(d => 'password' in d));
  assert.equal(r.body.data[1].same_as_current, true);
  assert.ok(h.queries.filter(q => q.includes('FROM PasswordHistory')).every(q => q.includes("password_id = '501'")));

  for (const who of ['bob', 'intern']) {
    const x = await h.request('GET', '/api/passwords/501/history', { as: who });
    assert.equal(x.status, 404, `${who} cannot see history`);
  }
});

test('reveal: one old value, audited; an entry of another password is not found', async (t) => {
  const h = load();
  t.after(h.close);
  const r = await h.request('POST', '/api/passwords/501/history/701/reveal', { as: 'alice', body: {} });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.password, 'older-Secret-0!');
  assert.ok(h.writes.some(w => w.table === 'ActivityLogs'), 'audited');

  const cross = await h.request('POST', '/api/passwords/503/history/701/reveal', { as: 'alice', body: {} });
  assert.equal(cross.status, 404);
  const bob = await h.request('POST', '/api/passwords/501/history/701/reveal', { as: 'bob', body: {} });
  assert.equal(bob.status, 404);
  const bad = await h.request('POST', `/api/passwords/501/history/${encodeURIComponent("1' OR '1'='1")}/reveal`, { as: 'alice', body: {} });
  assert.equal(bad.status, 400);
});

test('restore: current value goes to history, old one becomes current; restoring the current one is refused', async (t) => {
  const h = load();
  t.after(h.close);
  const r = await h.request('POST', '/api/passwords/501/history/701/restore', { as: 'alice', body: {} });
  assert.equal(r.status, 200, r.text);
  const saved = writes(h, 'PasswordHistory', 'insertRow')[0].arg;
  assert.equal(decrypt(saved.password), 'current-Secret-1!');
  assert.equal(saved.source, 'restore');
  const upd = writes(h, 'Passwords', 'updateRow')[0].arg;
  assert.equal(decrypt(upd.password), 'older-Secret-0!');
  assert.ok(upd.password_changed_time);
  assert.equal(upd.breach_count, 0);

  h.reset();
  const same = await h.request('POST', '/api/passwords/501/history/702/restore', { as: 'alice', body: {} });
  assert.equal(same.status, 409);
  assert.equal(h.writes.filter(w => w.table !== 'ActivityLogs').length, 0);
});

test('deleting a password removes its history', async (t) => {
  const h = load();
  t.after(h.close);
  const r = await h.request('DELETE', '/api/passwords/501', { as: 'alice' });
  assert.equal(r.status, 200, r.text);
  assert.ok(h.queries.some(q => /DELETE FROM PasswordHistory WHERE password_id IN \('501'\)/.test(q)));
});
