'use strict';

// TOTP (2FA codes) tests. Run from functions/:
//   node --test --test-force-exit tests/security.test.js tests/accessRequests.test.js tests/health.test.js tests/passwordHistory.test.js tests/totp.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadFunction, USERS } = require('./harness');

process.env.ENCRYPTION_KEY = 'ab'.repeat(32);
const { encrypt, decrypt } = require('../shared-utils/encryption');
const { totpCode, parseTotpInput } = require('../cred_360_function/totp');

const RFC_KEY = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // base32 of "12345678901234567890"

test('RFC 6238 test vectors (SHA1, 8 digits)', () => {
  const cfg = { secret: RFC_KEY, algorithm: 'SHA1', digits: 8, period: 30 };
  assert.equal(totpCode(cfg, 59e3), '94287082');
  assert.equal(totpCode(cfg, 1111111109e3), '07081804');
  assert.equal(totpCode(cfg, 1234567890e3), '89005924');
  assert.equal(totpCode(cfg, 20000000000e3), '65353130');
});

test('parse: bare keys (spaces, lowercase) and otpauth URIs; bad input refused', () => {
  assert.equal(parseTotpInput('gezd gnbv gy3t qojq gezd gnbv gy3t qojq').cfg.secret, RFC_KEY);
  const u = parseTotpInput(`otpauth://totp/ACME%20Co:jane@acme.test?secret=${RFC_KEY}&issuer=ACME%20Co&digits=8&period=60&algorithm=SHA256`).cfg;
  assert.deepEqual([u.issuer, u.account, u.digits, u.period, u.algorithm], ['ACME Co', 'jane@acme.test', 8, 60, 'SHA256']);
  for (const bad of ['', 'abc', 'not base32 !!!!!!!!!!', `otpauth://hotp/x?secret=${RFC_KEY}&counter=1`,
    `otpauth://totp/x?secret=${RFC_KEY}&digits=12`, `otpauth://totp/x?secret=${RFC_KEY}&algorithm=MD5`, 'otpauth://totp/x']) {
    assert.ok(parseTotpInput(bad).error, `refused: ${bad}`);
  }
});

const PW = {
  501: { ROWID: '501', name: 'Alice AWS', owner_id: '101', folder_id: '', is_active: true, password: encrypt('x-Secret-1!') },
  502: { ROWID: '502', name: 'Alice Old', owner_id: '101', folder_id: '', is_active: false, password: encrypt('y-Secret-2!') },
};
const KEY_ROW = (pid) => ({ ROWID: '9' + pid, password_id: pid, owner_id: '101', secret: encrypt(JSON.stringify({ secret: RFC_KEY, algorithm: 'SHA1', digits: 6, period: 30, issuer: 'AWS' })) });

function zcql({ shares = {}, keys = ['501', '502'] } = {}) {
  return [
    [/FROM PasswordTotp WHERE password_id = '(\d+)'/, (q, m) => (keys.includes(m[1]) ? [{ PasswordTotp: KEY_ROW(m[1]) }] : [])],
    [/FROM PasswordTotp WHERE owner_id = '(\d+)'/, (q, m) => (m[1] === '101' ? keys.map(k => ({ PasswordTotp: { password_id: k } })) : [])],
    [/FROM PasswordShares WHERE password_id = '(\d+)' AND share_type IN \('user','team'\)/, (q) => Object.entries(shares).filter(([email]) => q.includes(email)).map(([, perms]) => ({ PasswordShares: { permissions: perms, expiry: null } }))],
    [/FROM Passwords WHERE owner_id = '(\d+)'/, (q, m) => (/LIMIT 0,/.test(q) ? Object.values(PW).filter(p => p.owner_id === m[1]).map(p => ({ Passwords: { ...p } })) : [])],
    [/FROM Passwords WHERE ROWID = '?(\d+)'?/, (q, m) => (PW[m[1]] ? [{ Passwords: { ...PW[m[1]] } }] : [])],
  ];
}
const load = (opts) => loadFunction('cred_360_function', { users: USERS, zcql: zcql(opts) });

test('set: owner only; key stored encrypted in PasswordTotp, never returned; answers with a code', async (t) => {
  const h = load({ shares: { 'carol@test.local': 'view,edit' }, keys: [] });
  t.after(h.close);
  for (const who of ['carol', 'bob', 'admin']) {
    const r = await h.request('PUT', '/api/passwords/501/totp', { as: who, body: { key: RFC_KEY } });
    assert.equal(r.status, 404, `${who} cannot set the key`);
  }
  assert.equal(h.writes.filter(w => w.table === 'PasswordTotp').length, 0);

  const bad = await h.request('PUT', '/api/passwords/501/totp', { as: 'alice', body: { key: 'nope' } });
  assert.equal(bad.status, 400);

  const r = await h.request('PUT', '/api/passwords/501/totp', { as: 'alice', body: { key: RFC_KEY.toLowerCase() } });
  assert.equal(r.status, 200, r.text);
  assert.match(r.body.code, /^\d{6}$/);
  assert.ok(!r.text.includes(RFC_KEY), 'the key never goes back to the browser');
  const ins = h.writes.find(w => w.table === 'PasswordTotp' && w.op === 'insertRow').arg;
  assert.equal(ins.password_id, '501');
  assert.ok(!ins.secret.includes(RFC_KEY), 'stored encrypted');
  assert.equal(JSON.parse(decrypt(ins.secret)).secret, RFC_KEY);
  assert.ok(!h.writes.some(w => w.table === 'Passwords'), 'the Passwords row is never touched');
  assert.ok(h.queries.some(q => /DELETE FROM PasswordTotp WHERE password_id = '501'/.test(q)), 'replaces any older key');
});

test('code: view access gets the current code (non-owner audited); no access is 404; inactive blocks sharees', async (t) => {
  const h = load({ shares: { 'carol@test.local': 'view' } });
  t.after(h.close);
  const before = Date.now();
  const r = await h.request('POST', '/api/passwords/501/totp/code', { as: 'carol', body: {} });
  assert.equal(r.status, 200, r.text);
  const expect = [before, Date.now()].map(ms => totpCode({ secret: RFC_KEY, algorithm: 'SHA1', digits: 6, period: 30 }, ms));
  assert.ok(expect.includes(r.body.code));
  assert.ok(r.body.remaining >= 1 && r.body.remaining <= 30);
  assert.ok(!r.text.includes(RFC_KEY));
  assert.ok(h.writes.some(w => w.table === 'ActivityLogs'), 'non-owner view is audited');

  assert.equal((await h.request('POST', '/api/passwords/501/totp/code', { as: 'bob', body: {} })).status, 404);
  assert.equal((await h.request('POST', '/api/passwords/502/totp/code', { as: 'alice', body: {} })).status, 200, 'owner of an inactive one still can');
});

test('list: has_totp flag only; remove is owner only; deleting a password removes its key', async (t) => {
  const h = load();
  t.after(h.close);
  const list = await h.request('GET', '/api/passwords', { as: 'alice' });
  assert.equal(list.status, 200, list.text);
  assert.ok(list.body.data.every(p => p.has_totp === true));
  assert.ok(!list.text.includes(RFC_KEY));

  assert.equal((await h.request('DELETE', '/api/passwords/501/totp', { as: 'bob' })).status, 404);
  assert.equal((await h.request('DELETE', '/api/passwords/501/totp', { as: 'alice' })).status, 200);

  h.reset();
  assert.equal((await h.request('DELETE', '/api/passwords/501', { as: 'alice' })).status, 200);
  assert.ok(h.queries.some(q => /DELETE FROM PasswordTotp WHERE password_id IN \('501'\)/.test(q)));
});
