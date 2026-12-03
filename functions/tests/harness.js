'use strict';

// Test harness: loads a function's real Express app with `zcatalyst-sdk-node` replaced by an
// in-memory fake, so routes run their real authorization logic without touching the Data Store.
//
//   const h = loadFunction('cred_360_function', { users, zcql: [[/regex/, (q, m) => rows], ...] });
//   const res = await h.request('GET', '/api/passwords', { as: 'alice' });
//   h.writes  -> every insert/update/delete the route attempted
//   h.queries -> every ZCQL string the route ran
//   h.mails   -> every e-mail it tried to send

const path = require('path');
const Module = require('module');
const http = require('http');

function makeFake(state) {
  const fakeApp = (req) => {
    const app = {
      userManagement: () => ({
        getCurrentUser: async () => {
          const who = req && req.headers && req.headers['x-test-user'];
          if (!who) throw new Error('No session');
          const u = state.users.find(x => x.key === who);
          if (!u) throw new Error('No session');
          return JSON.parse(JSON.stringify(u.user));
        },
        getAllUsers: async () => state.users.map(u => JSON.parse(JSON.stringify(u.user))),
        resetPassword: async () => ({}),
      }),
      zcql: () => ({
        executeZCQLQuery: async (q) => {
          state.queries.push(q);
          for (const [re, fn] of state.zcql) {
            const m = re.exec(q);
            if (m) return fn(q, m);
          }
          return [];
        },
      }),
      datastore: () => ({
        table: (name) => {
          const rec = (op) => async (arg) => {
            state.writes.push({ table: name, op, arg });
            if (op === 'insertRow') return { ROWID: String(9000 + state.writes.length), ...arg };
            if (op === 'updateRow') return { ...arg };
            return arg;
          };
          return {
            insertRow: rec('insertRow'), insertRows: rec('insertRows'), updateRow: rec('updateRow'),
            updateRows: rec('updateRows'), deleteRow: rec('deleteRow'), deleteRows: rec('deleteRows'),
            getAllColumns: async () => [],
          };
        },
      }),
      email: () => ({ sendMail: async (m) => { state.mails.push(m); return {}; } }),
      filestore: () => ({
        folder: () => ({
          uploadFile: async (f) => { state.writes.push({ table: 'FileStore', op: 'upload', arg: f.name }); return { id: '777' }; },
          downloadFile: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]),
          deleteFile: async () => ({}),
        }),
        getAllFolders: async () => [{ id: '555', folder_name: 'x' }],
        createFolder: async () => ({ id: '556' }),
      }),
      stratus: () => ({
        bucket: () => {
          const objects = state.objects || (state.objects = new Map());
          const missing = () => Object.assign(new Error('No such key'), { statusCode: 404 });
          return {
            putObject: async (key, body) => { state.writes.push({ table: 'Stratus', op: 'put', arg: key }); objects.set(key, Buffer.from(body)); return true; },
            getObject: async (key) => { if (!objects.has(key)) throw missing(); return objects.get(key); },
            headObject: async (key) => objects.has(key),
            deleteObject: async (key) => { objects.delete(key); return {}; },
          };
        },
      }),
      cache: () => ({ segment: () => ({ get: async () => null, put: async () => ({}) }) }),
    };
    return app;
  };
  return { initialize: (req) => fakeApp(req) };
}

function loadFunction(fnDir, { users = [], zcql = [] } = {}) {
  const base = path.join(__dirname, '..', fnDir);
  const state = { users, zcql, queries: [], writes: [], mails: [] };
  const fake = makeFake(state);

  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'zcatalyst-sdk-node') return fake;
    return origLoad.apply(this, arguments);
  };
  // Fresh copy of the function (and its shared-utils caches) for every harness.
  Object.keys(require.cache).forEach(k => { if (k.startsWith(base)) delete require.cache[k]; });
  process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || 'ab'.repeat(32);
  const app = require(path.join(base, 'index.js'));
  Module._load = origLoad;

  let server;
  const ready = new Promise((resolve) => { server = http.createServer(app).listen(0, '127.0.0.1', resolve); });

  async function request(method, url, { as, body, form } = {}) {
    await ready;
    const { port } = server.address();
    const headers = form ? {} : { 'content-type': 'application/json' };
    if (as) headers['x-test-user'] = as;
    const payload = form || (body ? JSON.stringify(body) : undefined);
    const res = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers, body: payload });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* not json */ }
    return { status: res.status, body: json, text, headers: res.headers };
  }

  const reset = () => { state.queries.length = 0; state.writes.length = 0; state.mails.length = 0; };
  const close = () => new Promise(r => server.close(r));
  return { request, state, get queries() { return state.queries; }, get writes() { return state.writes; }, get mails() { return state.mails; }, reset, close };
}

// Users used across tests. Roles use Catalyst role names (mapped by ROLE_MAP).
const USERS = [
  { key: 'alice', user: { user_id: '101', email_id: 'alice@test.local', first_name: 'Alice', role_details: { role_name: 'App User' } } },
  { key: 'bob',   user: { user_id: '102', email_id: 'bob@test.local',   first_name: 'Bob',   role_details: { role_name: 'App User' } } },
  { key: 'carol', user: { user_id: '103', email_id: 'carol@test.local', first_name: 'Carol', role_details: { role_name: 'App User' } } },
  { key: 'admin', user: { user_id: '100', email_id: 'admin@test.local', first_name: 'Ada',   role_details: { role_name: 'App Administrator' } } },
  { key: 'intern', user: { user_id: '104', email_id: 'intern@test.local', first_name: 'Ian', role_details: { role_name: 'Intern' } } },
];

module.exports = { loadFunction, USERS };
