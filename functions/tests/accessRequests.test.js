'use strict';

// Temporary access (AccessRequests) tests. Run from functions/:  node --test --test-force-exit tests/
// Real Express routes, fake Catalyst SDK (see harness.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadFunction, USERS } = require('./harness');

process.env.ENCRYPTION_KEY = 'ab'.repeat(32);
const { encrypt } = require('../shared-utils/encryption');

const PW = {
  501: { ROWID: '501', name: 'Alice GitHub', owner_id: '101', folder_id: '', is_active: true, password: encrypt('alice-secret-1!') },
  502: { ROWID: '502', name: 'Bob AWS', owner_id: '102', folder_id: '', is_active: true, password: encrypt('bob-secret-2!') },
};

function accessZcql({ requests = [], shares = {}, shareRows = {} } = {}) {
  const byId = Object.fromEntries(requests.map(r => [r.ROWID, r]));
  return [
    [/FROM AccessRequests WHERE ROWID = (\d+)/, (q, m) => (byId[m[1]] ? [{ AccessRequests: { ...byId[m[1]] } }] : [])],
    [/FROM AccessRequests WHERE requester_id = '(\d+)' AND status = 'pending'/, (q, m) => requests.filter(r => r.requester_id === m[1] && r.status === 'pending').map(r => ({ AccessRequests: r }))],
    [/FROM AccessRequests WHERE (approver_id|requester_id) = '(\d+)'/, (q, m) => (/LIMIT 0,/.test(q) ? requests.filter(r => r[m[1]] === m[2]).map(r => ({ AccessRequests: r })) : [])],
    [/FROM PasswordShares WHERE password_id = '(\d+)' AND share_type = 'user' AND shared_with = '([^']+)'/, (q, m) => (shares[`${m[1]}|${m[2]}`] ? [{ PasswordShares: shares[`${m[1]}|${m[2]}`] }] : [])],
    [/FROM PasswordShares WHERE ROWID = (\d+)/, (q, m) => (shareRows[m[1]] ? [{ PasswordShares: shareRows[m[1]] }] : [])],
    [/FROM PasswordShares WHERE ROWID IN/, () => Object.values(shareRows).map(s => ({ PasswordShares: s }))],
    [/FROM Passwords WHERE ROWID = '?(\d+)'?/, (q, m) => (PW[m[1]] ? [{ Passwords: PW[m[1]] }] : [])],
  ];
}

const PENDING_501 = { ROWID: '801', requester_id: '103', requester_email: 'carol@test.local', approver_id: '101', password_id: '501', item_name: 'Alice GitHub', reason: 'deploy', duration_hours: '4', permissions: 'view', status: 'pending' };
const PENDING_FREE = { ROWID: '802', requester_id: '103', requester_email: 'carol@test.local', approver_id: '102', password_id: '', item_name: 'Prod DB', reason: 'incident', duration_hours: '1', permissions: 'view,edit', status: 'pending' };
const writesTo = (h, table) => h.writes.filter(w => w.table === table);
const load = (opts) => loadFunction('cred_360_function', { users: USERS, zcql: accessZcql(opts) });

test('request: a password never shared with me cannot be named (no probing); nothing is stored', async (t) => {
  const h = load();
  t.after(h.close);
  const r = await h.request('POST', '/api/access-requests', { as: 'carol', body: { password_id: '501', duration_hours: 4, reason: 'need it' } });
  assert.equal(r.status, 403);
  assert.ok(!r.text.includes('Alice GitHub'), 'the name of a password I never had must not leak');
  assert.equal(writesTo(h, 'AccessRequests').length, 0);
});

test('request: renewing an expired share asks its owner; free text asks a named person; bad input refused', async (t) => {
  const h = load({ shares: { '501|carol@test.local': { ROWID: '940', expiry: '2020-01-01 00:00:00', permissions: 'view' } } });
  t.after(h.close);
  const ok = await h.request('POST', '/api/access-requests', { as: 'carol', body: { password_id: '501', duration_hours: 4, reason: 'deploy fix' } });
  assert.equal(ok.status, 200, ok.text);
  const ins = writesTo(h, 'AccessRequests').find(w => w.op === 'insertRow').arg;
  assert.equal(ins.approver_id, '101');
  assert.equal(ins.requester_id, '103');
  assert.equal(ins.status, 'pending');
  assert.equal(ins.permissions, 'view');
  assert.deepEqual(ok.body.notify_to, ['101'], 'only the owner is notified');

  h.reset();
  const bad = [
    { approver_id: '102', item_name: 'Prod DB', duration_hours: 5, reason: 'x y z' },          // not an allowed duration
    { approver_id: '103', item_name: 'Prod DB', duration_hours: 4, reason: 'my own' },         // myself
    { approver_id: "1' OR '1'='1", item_name: 'Prod DB', duration_hours: 4, reason: 'inj' },   // not an id
    { approver_id: '999', item_name: 'Prod DB', duration_hours: 4, reason: 'nobody' },         // not a user
    { approver_id: '102', item_name: 'Prod DB', duration_hours: 4, reason: '' },               // no reason
    { approver_id: '102', item_name: 'Prod DB', duration_hours: 4, reason: 'del', permissions: 'delete' },
  ];
  for (const body of bad) {
    const r = await h.request('POST', '/api/access-requests', { as: 'carol', body });
    assert.ok(r.status >= 400 && r.status < 500, `refused: ${JSON.stringify(body)} -> ${r.status}`);
  }
  assert.equal(writesTo(h, 'AccessRequests').length, 0);
  assert.ok(!h.queries.some(q => q.includes("OR '1'='1")));

  const free = await h.request('POST', '/api/access-requests', { as: 'carol', body: { approver_id: '102', item_name: 'Prod DB', duration_hours: 24, reason: 'incident', permissions: 'edit' } });
  assert.equal(free.status, 200, free.text);
  const ins2 = writesTo(h, 'AccessRequests').find(w => w.op === 'insertRow').arg;
  assert.equal(ins2.password_id, '');
  assert.equal(ins2.permissions, 'view,edit');
});

test('request: a duplicate open request is refused', async (t) => {
  const h = load({ requests: [PENDING_FREE] });
  t.after(h.close);
  const r = await h.request('POST', '/api/access-requests', { as: 'carol', body: { approver_id: '102', item_name: 'prod db', duration_hours: 1, reason: 'again' } });
  assert.equal(r.status, 409);
  assert.equal(writesTo(h, 'AccessRequests').length, 0);
});

test('approve: only the addressee decides; the grant is a user share that expires, never with delete', async (t) => {
  const h = load({ requests: [PENDING_501] });
  t.after(h.close);
  for (const who of ['bob', 'carol', 'admin']) {
    const r = await h.request('POST', '/api/access-requests/801/approve', { as: who, body: {} });
    assert.equal(r.status, 404, `${who} is not the approver`);
  }
  assert.equal(h.writes.length, 0);

  const before = Date.now();
  const r = await h.request('POST', '/api/access-requests/801/approve', { as: 'alice', body: { duration_hours: 8 } });
  assert.equal(r.status, 200, r.text);
  const share = h.writes.find(w => w.table === 'PasswordShares' && w.op === 'insertRow').arg;
  assert.equal(share.password_id, '501');
  assert.equal(share.share_type, 'user');
  assert.equal(share.shared_with, 'carol@test.local');
  assert.equal(share.permissions, 'view');
  const ends = new Date(share.expiry.replace(' ', 'T') + 'Z').getTime();
  assert.ok(Math.abs(ends - (before + 8 * 3600e3)) < 60e3, 'expiry is 8 hours from now');
  const upd = writesTo(h, 'AccessRequests').find(w => w.op === 'updateRow').arg;
  assert.equal(upd.status, 'approved');
  assert.equal(upd.access_until, share.expiry);
  assert.deepEqual(r.body.notify_to, ['103']);
});

test('approve: permanent access is never downgraded; non-owners and interns cannot grant', async (t) => {
  const h = load({
    requests: [PENDING_501, PENDING_FREE, { ...PENDING_FREE, ROWID: '804', approver_id: '104' }],
    shares: { '501|carol@test.local': { ROWID: '941', expiry: null, permissions: 'view,edit' } },
  });
  t.after(h.close);
  assert.equal((await h.request('POST', '/api/access-requests/801/approve', { as: 'alice', body: {} })).status, 409);
  // Bob picks a password he does not own (Alice's) for a free-text request.
  assert.equal((await h.request('POST', '/api/access-requests/802/approve', { as: 'bob', body: { password_id: '501' } })).status, 403);
  assert.equal((await h.request('POST', '/api/access-requests/804/approve', { as: 'intern', body: { password_id: '502' } })).status, 403);
  assert.ok(!h.writes.some(w => w.table === 'PasswordShares'));
  assert.ok(!h.writes.some(w => w.table === 'AccessRequests'));
});

test("list: each box reads only the caller's own rows; deny and cancel belong to the right person", async (t) => {
  const h = load({ requests: [PENDING_501, PENDING_FREE] });
  t.after(h.close);
  const inbox = await h.request('GET', '/api/access-requests?box=incoming', { as: 'alice' });
  assert.equal(inbox.status, 200);
  assert.deepEqual(inbox.body.data.map(d => d.ROWID), ['801']);
  assert.equal(inbox.body.pending, 1);
  const arQueries = h.queries.filter(q => q.includes('FROM AccessRequests'));
  assert.ok(arQueries.length && arQueries.every(q => /WHERE approver_id = '101'/.test(q)), 'scoped to me, never the whole table');

  assert.equal((await h.request('POST', '/api/access-requests/801/deny', { as: 'bob' })).status, 404);
  assert.equal((await h.request('POST', '/api/access-requests/801/cancel', { as: 'alice' })).status, 404);
  assert.equal(writesTo(h, 'AccessRequests').length, 0);
  assert.equal((await h.request('POST', '/api/access-requests/801/deny', { as: 'alice', body: { note: 'use staging' } })).status, 200);
  assert.equal(writesTo(h, 'AccessRequests')[0].arg.status, 'denied');
  assert.equal((await h.request('POST', '/api/access-requests/802/cancel', { as: 'carol' })).status, 200);
});

test('end: removes only the temporary share this request created; outsiders refused', async (t) => {
  const APPROVED = { ...PENDING_501, ROWID: '803', status: 'approved', share_id: '950', access_until: '2999-01-01 00:00:00' };
  const h = load({
    requests: [APPROVED, { ...APPROVED, ROWID: '805', share_id: '951' }],
    shareRows: {
      950: { ROWID: '950', password_id: '501', shared_with: 'carol@test.local', share_type: 'user', expiry: '2999-01-01 00:00:00' },
      951: { ROWID: '951', password_id: '501', shared_with: 'carol@test.local', share_type: 'user', expiry: null }, // made permanent since
    },
  });
  t.after(h.close);
  assert.equal((await h.request('POST', '/api/access-requests/803/end', { as: 'bob' })).status, 404);
  assert.equal(h.writes.length, 0);

  assert.equal((await h.request('POST', '/api/access-requests/803/end', { as: 'carol' })).status, 200);
  assert.deepEqual(writesTo(h, 'PasswordShares').map(w => [w.op, w.arg]), [['deleteRow', '950']]);
  assert.equal(writesTo(h, 'AccessRequests')[0].arg.status, 'ended');

  h.reset();
  assert.equal((await h.request('POST', '/api/access-requests/805/end', { as: 'alice' })).status, 200);
  assert.ok(!writesTo(h, 'PasswordShares').length, 'a permanent share is left alone');
});

test('route ids are validated before any query (injection guard)', async (t) => {
  const h = load();
  t.after(h.close);
  const r = await h.request('POST', `/api/access-requests/${encodeURIComponent("1 OR 1=1")}/approve`, { as: 'alice', body: {} });
  assert.equal(r.status, 400);
  assert.equal(h.queries.length, 0);
});
