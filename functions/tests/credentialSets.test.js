'use strict';

// Credential sets tests. Run from functions/ with the other test files listed explicitly.

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadFunction, USERS } = require('./harness');

process.env.ENCRYPTION_KEY = 'ab'.repeat(32);
const { encrypt, decrypt } = require('../shared-utils/encryption');
const { cleanFields } = require('../cred_360_function/credentialSets');

const FIELDS = [
  { id: 'fhead0001', type: 'label', label: 'Production' },
  { id: 'furl00001', type: 'url', label: 'Endpoint', value: 'https://api.stripe.test' },
  { id: 'fcid00001', type: 'text', label: 'Client ID', value: 'client-123' },
  { id: 'fsec00001', type: 'secret', label: 'Secret key', value: 'sk_live_TOPSECRET' },
];
const SET = { ROWID: '601', name: 'Stripe API', description: 'payments', owner_id: '101', fields: encrypt(JSON.stringify(FIELDS)), field_count: '3', secret_count: '1', created_time: '2026-12-01 10:00:00', updated_by: '101' };

// shares: rows of CredentialSetShares
function zcql({ shares = [], teams = { 102: ['301'] } } = {}) {
  return [
    [/FROM CredentialSets WHERE ROWID = '(\d+)'/, (q, m) => (m[1] === '601' ? [{ CredentialSets: { ...SET } }] : [])],
    [/FROM CredentialSets WHERE ROWID IN/, () => [{ CredentialSets: { ...SET } }]],
    [/FROM CredentialSets WHERE owner_id = '(\d+)'/, (q, m) => (/LIMIT 0,/.test(q) && m[1] === '101' ? [{ CredentialSets: { ...SET } }] : [])],
    [/FROM CredentialSetShares WHERE set_id = '601' AND shared_with IN \(([^)]*)\)/, (q, m) => shares.filter(s => m[1].includes(`'${s.shared_with}'`)).map(s => ({ CredentialSetShares: s }))],
    [/FROM CredentialSetShares WHERE shared_with IN \(([^)]*)\)/, (q, m) => (/LIMIT 0,/.test(q) ? shares.filter(s => m[1].includes(`'${s.shared_with}'`)).map(s => ({ CredentialSetShares: s })) : [])],
    [/FROM CredentialSetShares WHERE created_by/, () => []],
    [/FROM CredentialSetShares WHERE set_id = '601' AND share_type/, () => []],
    [/FROM TeamMembers WHERE user_id = '(\d+)'/, (q, m) => (teams[m[1]] || []).map(t => ({ TeamMembers: { team_id: t } }))],
    [/FROM Teams WHERE ROWID = (\d+)/, (q, m) => [{ Teams: { ROWID: m[1], name: 'Platform' } }]],
    [/FROM TeamMembers WHERE team_id = '(\d+)' AND user_id = '(\d+)'/, (q, m) => ((teams[m[2]] || []).includes(m[1]) ? [{ TeamMembers: { ROWID: '1' } }] : [])],
  ];
}
const load = (opts) => loadFunction('cred_360_function', { users: USERS, zcql: zcql(opts) });
const w = (h, table, op) => h.writes.filter(x => x.table === table && (!op || x.op === op));

test('cleanFields: validates types, keeps an unchanged secret, encrypts everything', () => {
  assert.ok(cleanFields([]).error);
  assert.ok(cleanFields([{ type: 'script', label: 'x', value: 'y' }]).error);
  assert.ok(cleanFields([{ type: 'text', label: '', value: 'y' }]).error);
  const kept = cleanFields([{ id: 'fsec00001', type: 'secret', label: 'Secret key', value: null }], FIELDS);
  assert.equal(kept.fields[0].value, 'sk_live_TOPSECRET');
  assert.ok(!kept.stored.includes('sk_live'));
  assert.equal(JSON.parse(decrypt(kept.stored))[0].value, 'sk_live_TOPSECRET');
  assert.ok(cleanFields([{ type: 'note', label: 'Big', value: 'x'.repeat(4001) }]).error);
  assert.ok(cleanFields(Array.from({ length: 41 }, (_, i) => ({ type: 'text', label: `f${i}`, value: '' }))).error);
});

test('create: stored encrypted through admin scope; response carries no field values', async (t) => {
  const h = load();
  t.after(h.close);
  const r = await h.request('POST', '/api/credential-sets', { as: 'alice', body: { name: 'Twilio', fields: [{ type: 'text', label: 'SID', value: 'AC1' }, { type: 'secret', label: 'Token', value: 'tok-SECRET-9' }] } });
  assert.equal(r.status, 200, r.text);
  const ins = w(h, 'CredentialSets', 'insertRow')[0].arg;
  assert.equal(ins.owner_id, '101');
  assert.ok(!ins.fields.includes('tok-SECRET-9'));
  assert.equal(ins.secret_count, 1);
  assert.ok(!r.text.includes('tok-SECRET-9'));
  assert.equal((await h.request('POST', '/api/credential-sets', { as: 'alice', body: { name: '', fields: [] } })).status, 400);
});

test('read: owner and sharees get fields with secrets masked; strangers 404; reveal one secret, audited for sharees', async (t) => {
  const h = load({ shares: [{ ROWID: '701', set_id: '601', share_type: 'user', shared_with: 'carol@test.local', permissions: 'view', expiry: null, is_viewed: 'false' }] });
  t.after(h.close);
  const own = await h.request('GET', '/api/credential-sets/601', { as: 'alice' });
  assert.equal(own.status, 200, own.text);
  const sec = own.body.data.fields.find(f => f.type === 'secret');
  assert.equal(sec.value, null);
  assert.equal(sec.has_value, true);
  assert.ok(!own.text.includes('sk_live_TOPSECRET'));
  assert.equal(own.body.data.fields.find(f => f.label === 'Client ID').value, 'client-123');

  const carol = await h.request('GET', '/api/credential-sets/601', { as: 'carol' });
  assert.equal(carol.status, 200);
  assert.ok(!carol.text.includes('sk_live_TOPSECRET'));
  assert.ok(w(h, 'CredentialSetShares', 'updateRows').length, 'first open marks the share viewed');

  for (const who of ['bob', 'admin']) {
    assert.equal((await h.request('GET', '/api/credential-sets/601', { as: who })).status, 404, `${who} has no access`);
    assert.equal((await h.request('POST', '/api/credential-sets/601/fields/fsec00001/reveal', { as: who, body: {} })).status, 404);
  }

  h.reset();
  const rev = await h.request('POST', '/api/credential-sets/601/fields/fsec00001/reveal', { as: 'carol', body: {} });
  assert.equal(rev.status, 200);
  assert.equal(rev.body.value, 'sk_live_TOPSECRET');
  assert.ok(h.writes.some(x => x.table === 'ActivityLogs'), 'sharee reveal is audited');
  assert.equal((await h.request('POST', '/api/credential-sets/601/fields/fcid00001/reveal', { as: 'carol', body: {} })).status, 404, 'only secret fields are revealed');
  assert.equal((await h.request('POST', `/api/credential-sets/601/fields/${encodeURIComponent("x' OR '1'='1")}/reveal`, { as: 'carol', body: {} })).status, 400);
});

test('edit: view-only sharee refused; edit sharee (via team) can change fields; expired share gives nothing', async (t) => {
  const h = load({ shares: [
    { ROWID: '702', set_id: '601', share_type: 'user', shared_with: 'carol@test.local', permissions: 'view', expiry: null },
    { ROWID: '703', set_id: '601', share_type: 'team', shared_with: '301', permissions: 'view,edit', expiry: '2999-01-01 00:00:00' },
    { ROWID: '704', set_id: '601', share_type: 'user', shared_with: 'intern@test.local', permissions: 'view,edit', expiry: '2020-01-01 00:00:00' },
  ] });
  t.after(h.close);
  const body = { name: 'Stripe API', fields: [{ id: 'fsec00001', type: 'secret', label: 'Secret key', value: null }, { type: 'text', label: 'Added', value: 'new' }] };
  assert.equal((await h.request('PUT', '/api/credential-sets/601', { as: 'carol', body })).status, 404);
  assert.equal((await h.request('GET', '/api/credential-sets/601', { as: 'intern' })).status, 404, 'expired share');
  assert.equal(w(h, 'CredentialSets').length, 0);

  const r = await h.request('PUT', '/api/credential-sets/601', { as: 'bob', body });
  assert.equal(r.status, 200, r.text);
  const upd = w(h, 'CredentialSets', 'updateRow')[0].arg;
  const saved = JSON.parse(decrypt(upd.fields));
  assert.equal(saved.find(f => f.id === 'fsec00001').value, 'sk_live_TOPSECRET', 'masked secret kept');
  assert.equal(upd.updated_by, '102');
  assert.deepEqual(r.body.notify_to, ['101'], 'owner told about the change');

  assert.equal((await h.request('DELETE', '/api/credential-sets/601', { as: 'bob' })).status, 404, 'only the owner deletes');
  assert.equal((await h.request('POST', '/api/credential-sets/601/shares', { as: 'bob', body: { share_type: 'user', shared_with: 'carol@test.local' } })).status, 404, 'only the owner shares');
});

test('share: owner shares with a user or own team, expiry applied, recipient notified; deleting purges shares', async (t) => {
  const h = load({ teams: { 101: ['301'] } });
  t.after(h.close);
  const r = await h.request('POST', '/api/credential-sets/601/shares', { as: 'alice', body: { share_type: 'user', shared_with: 'carol@test.local', permissions: 'edit', expiry_days: 7 } });
  assert.equal(r.status, 200, r.text);
  const ins = w(h, 'CredentialSetShares', 'insertRow')[0].arg;
  assert.equal(ins.permissions, 'view,edit');
  assert.ok(ins.expiry && ins.expiry > '2026');
  assert.deepEqual(r.body.notify_to, ['103']);

  assert.equal((await h.request('POST', '/api/credential-sets/601/shares', { as: 'alice', body: { share_type: 'user', shared_with: 'alice@test.local' } })).status, 400);
  assert.equal((await h.request('POST', '/api/credential-sets/601/shares', { as: 'alice', body: { share_type: 'user', shared_with: 'nobody@x.test' } })).status, 404);
  assert.equal((await h.request('POST', '/api/credential-sets/601/shares', { as: 'alice', body: { share_type: 'team', shared_with: '999' } })).status, 403, 'not my team');
  assert.equal((await h.request('POST', '/api/credential-sets/601/shares', { as: 'alice', body: { share_type: 'team', shared_with: '301' } })).status, 200);

  h.reset();
  assert.equal((await h.request('DELETE', '/api/credential-sets/601', { as: 'alice' })).status, 200);
  assert.ok(h.queries.some(x => /DELETE FROM CredentialSetShares WHERE set_id = '601'/.test(x)));
});

test('list: mine and shared-with-me, scoped queries only, no field contents', async (t) => {
  const h = load({ shares: [{ ROWID: '705', set_id: '601', share_type: 'user', shared_with: 'carol@test.local', permissions: 'view', expiry: null }] });
  t.after(h.close);
  const mine = await h.request('GET', '/api/credential-sets', { as: 'alice' });
  assert.equal(mine.status, 200, mine.text);
  assert.equal(mine.body.mine.length, 1);
  assert.ok(!mine.text.includes('client-123') && !mine.text.includes('sk_live'));
  const theirs = await h.request('GET', '/api/credential-sets', { as: 'carol' });
  assert.equal(theirs.body.shared.length, 1);
  assert.equal(theirs.body.shared[0].owner_name, 'Alice');
  assert.ok(h.queries.filter(x => x.includes('FROM CredentialSets ') && !x.includes('ROWID')).every(x => /owner_id = '\d+'/.test(x)), 'never the whole table');
});
