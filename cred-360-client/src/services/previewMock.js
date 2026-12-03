// LOCAL PREVIEW ONLY. Installs an in-memory mock backend so the whole app renders with realistic
// dummy data and no Catalyst backend / sign-in.
//
//   import installPreviewMock from './services/previewMock';
//   if (process.env.REACT_APP_PREVIEW === '1') installPreviewMock(axios);
//
// It replaces axios' network adapter (everything that goes through axios / services/api.js) and ALSO
// wraps window.fetch for '/server/...' URLs, because AuthContext, GlobalSearch and ExternalUsers call
// fetch() directly. Writes mutate the arrays below for the lifetime of the page. No secrets, no
// real network, nothing here is ever sent anywhere. Handlers never throw.

/* eslint-disable no-use-before-define */

// ───────────────────────────── helpers ─────────────────────────────
const NOW = Date.now();
const DAY = 86_400_000;
const MIN = 60_000;
const fmt = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const d = (days = 0, mins = 0) => fmt(NOW + days * DAY + mins * MIN); // UTC 'YYYY-MM-DD HH:mm:ss'
const m = (mins) => fmt(NOW + mins * MIN);
const utcMs = (s) => (s ? new Date(String(s).replace(' ', 'T') + 'Z').getTime() : NaN);
const sid = (n) => String(1700000000000 + n); // seed ids: same length as Date.now(), always smaller
let seq = 0;
const newId = () => String(Date.now() + (++seq));
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const str = (v) => (v === undefined || v === null ? '' : String(v));
const same = (a, b) => str(a) === str(b);
const isFalse = (v) => v === false || v === 'false';

const permArr = (p) => (Array.isArray(p) ? p : str(p).split(',').map((x) => x.trim()).filter(Boolean));
const permStr = (p) => permArr(p).join(',');

const strengthOf = (pw) => {
  if (!pw) return 'weak';
  let s = 0;
  if (pw.length >= 8) s++;
  if (pw.length >= 12) s++;
  if (/[A-Z]/.test(pw)) s++;
  if (/[a-z]/.test(pw)) s++;
  if (/[0-9]/.test(pw)) s++;
  if (/[^A-Za-z0-9]/.test(pw)) s++;
  return s <= 2 ? 'weak' : s <= 4 ? 'moderate' : 'strong';
};
const domainOf = (email) => str(email).split('@')[1] || '';
const randHex = (n) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
const makePassphrase = () => `${['maple', 'river', 'cobalt', 'amber', 'falcon', 'orbit'][Math.floor(Math.random() * 6)]}-${['tiger', 'delta', 'ember', 'lotus', 'quartz', 'nova'][Math.floor(Math.random() * 6)]}-${Math.floor(1000 + Math.random() * 9000)}`;

// ───────────────────────────── users / roles ─────────────────────────────
const ROLE_NAME = { Admin: 'App Administrator', 'Team Lead': 'TeamLead', Employee: 'App User', Intern: 'Intern' };

const U = {
  alex: sid(101), priya: sid(102), rahul: sid(103), ananya: sid(104), vikram: sid(105),
  sneha: sid(106), arjun: sid(107), meera: sid(108), karan: sid(109), divya: sid(110),
};

const mkUser = (id, first, last, role, joinedDaysAgo, extra = {}) => ({
  user_id: id, first_name: first, last_name: last,
  email_id: `${first}.${last}`.toLowerCase().replace(/\s/g, '') + '@cred360.io',
  role, status: 'ACTIVE', is_confirmed: true, created_time: d(-joinedDaysAgo), ...extra,
});

const users = [
  mkUser(U.alex, 'Alex', 'Morgan', 'Admin', 420, { email_id: 'alex@example.com' }),
  mkUser(U.priya, 'Priya', 'Sharma', 'Team Lead', 380),
  mkUser(U.rahul, 'Rahul', 'Verma', 'Employee', 300),
  mkUser(U.ananya, 'Ananya', 'Iyer', 'Employee', 260),
  mkUser(U.vikram, 'Vikram', 'Singh', 'Team Lead', 240),
  mkUser(U.sneha, 'Sneha', 'Reddy', 'Employee', 190),
  mkUser(U.arjun, 'Arjun', 'Mehta', 'Intern', 75),
  mkUser(U.meera, 'Meera', 'Nair', 'Employee', 40),
  mkUser(U.karan, 'Karan', 'Patel', 'Intern', 22, { status: 'DISABLE' }),
  mkUser(U.divya, 'Divya', 'Menon', 'Admin', 8, { is_confirmed: false }),
];
const userById = (id) => users.find((u) => same(u.user_id, id));
const userByEmail = (e) => users.find((u) => str(u.email_id).toLowerCase() === str(e).toLowerCase());
const nameOf = (u) => (u ? (`${u.first_name || ''} ${u.last_name || ''}`.trim() || u.email_id) : 'Unknown');
const ME = U.alex;
const me = () => userById(ME);
const MY_EMAIL = () => me().email_id;

const catalystUser = (u) => ({
  user_id: u.user_id, first_name: u.first_name, last_name: u.last_name, email_id: u.email_id,
  role_details: { role_id: sid(900 + Object.keys(ROLE_NAME).indexOf(u.role)), role_name: u.role }, // the real /api/userinfo maps Catalyst role names ('App Administrator') to app roles ('Admin')
  role: u.role, status: u.status, is_confirmed: u.is_confirmed, created_time: u.created_time, zaid: '60073973215',
});
const formatUser = (u) => ({
  ROWID: u.user_id, first_name: u.first_name || '', last_name: u.last_name || '', name: nameOf(u),
  email: u.email_id, role: u.role, profile_image: null, joined: u.created_time,
  status: String(u.status || 'ACTIVE').toUpperCase(), confirmed: u.is_confirmed !== false,
});

const PERMISSIONS = [
  { key: 'passwords.create', group: 'Passwords', label: 'Create passwords', description: 'Store new passwords in their own vault.' },
  { key: 'passwords.share', group: 'Passwords', label: 'Share with users & teams', description: 'Share a password they own with colleagues or teams.' },
  { key: 'passwords.share_external', group: 'Passwords', label: 'Share externally', description: 'Create passphrase-protected links for people outside the workspace.' },
  { key: 'folders.create', group: 'Folders', label: 'Create folders', description: 'Organise passwords into folders.' },
  { key: 'folders.share', group: 'Folders', label: 'Share folders', description: 'Share a folder (and everything inside) with users or teams.' },
  { key: 'teams.create', group: 'Teams', label: 'Create teams', description: 'Create new teams and become their first member.' },
  { key: 'teams.manage_all', group: 'Teams', label: 'Manage every team', description: 'Edit, delete and change members of any team, not just their own.' },
  { key: 'users.invite', group: 'Users', label: 'Invite users', description: 'Send invitations to new people.' },
  { key: 'users.edit', group: 'Users', label: 'Edit users', description: "Change other people's name or details." },
  { key: 'users.roles', group: 'Users', label: 'Change roles', description: 'Promote or demote other users.' },
  { key: 'users.disable', group: 'Users', label: 'Enable / disable users', description: 'Block a user from signing in, or restore access.' },
  { key: 'users.delete', group: 'Users', label: 'Delete users', description: 'Permanently remove a user and their team memberships.' },
  { key: 'logs.org', group: 'Audit', label: 'View organisation logs', description: 'See the activity of every user, not just their own.' },
  { key: 'shares.manage_all', group: 'Audit', label: "Revoke anyone's shares", description: 'Revoke shares that other people created.' },
  { key: 'chat.use', group: 'Collaboration', label: 'Use team chat', description: 'Read and write in the chat of teams they belong to.' },
];
const ALL_PERMS = PERMISSIONS.map((p) => p.key);
const ROLE_PERMISSIONS = {
  Admin: ALL_PERMS,
  'Team Lead': ['passwords.create', 'passwords.share', 'passwords.share_external', 'folders.create', 'folders.share', 'teams.create', 'users.invite', 'chat.use'],
  Employee: ['passwords.create', 'passwords.share', 'passwords.share_external', 'folders.create', 'folders.share', 'chat.use'],
  Intern: ['passwords.create', 'folders.create', 'chat.use'],
};
const ROLE_DESC = {
  Admin: 'Full control of the workspace: users, roles, teams, sharing and audit logs.',
  'Team Lead': 'Runs teams: creates teams, invites Employees and Interns, shares internally and externally.',
  Employee: 'Day-to-day user: manages their own vault and shares with colleagues and teams.',
  Intern: 'Limited access: keeps their own vault and receives shares, cannot share onward.',
};
const ROLES = ['Admin', 'Team Lead', 'Employee', 'Intern'];

// ───────────────────────────── categories ─────────────────────────────
const categories = [
  ['Cloud', '#2563eb', 'cloud', 300], ['Dev', '#7c3aed', 'code', 290], ['Design', '#db2777', 'palette', 280],
  ['Finance', '#059669', 'bank', 270], ['Social', '#d97706', 'share', 260], ['Infra', '#dc2626', 'server', 250],
].map(([name, color, icon, ago], i) => ({
  ROWID: sid(200 + i), name, color, icon, created_by: ME, created_time: d(-ago),
}));

// ───────────────────────────── folders ─────────────────────────────
const F = { cloud: sid(301), dev: sid(302), design: sid(303), fin: sid(304), infra: sid(305), clients: sid(306), acme: sid(307), mkt: sid(320), ops: sid(321), alerts: sid(322) };
const folders = [
  { ROWID: F.cloud, name: 'Cloud Accounts', parent_folder_id: '', owner_id: ME, created_time: d(-210), is_active: true },
  { ROWID: F.dev, name: 'Dev Tools', parent_folder_id: '', owner_id: ME, created_time: d(-190), is_active: true },
  { ROWID: F.design, name: 'Design Studio', parent_folder_id: '', owner_id: ME, created_time: d(-150), is_active: true },
  { ROWID: F.fin, name: 'Finance', parent_folder_id: '', owner_id: ME, created_time: d(-120), is_active: true },
  { ROWID: F.infra, name: 'Infra Secrets', parent_folder_id: F.cloud, owner_id: ME, created_time: d(-100), is_active: true },
  { ROWID: F.clients, name: 'Client Projects', parent_folder_id: '', owner_id: ME, created_time: d(-60), is_active: true },
  { ROWID: F.acme, name: 'Acme Corp', parent_folder_id: F.clients, owner_id: ME, created_time: d(-45), is_active: true },
  // owned by colleagues (shared with me)
  { ROWID: F.mkt, name: 'Marketing Accounts', parent_folder_id: '', owner_id: U.priya, created_time: d(-90), is_active: true },
  { ROWID: F.ops, name: 'Ops Runbooks', parent_folder_id: '', owner_id: U.vikram, created_time: d(-80), is_active: true },
  { ROWID: F.alerts, name: 'Alert Routing', parent_folder_id: F.ops, owner_id: U.vikram, created_time: d(-70), is_active: true },
];

// ───────────────────────────── passwords ─────────────────────────────
const P = (n, name, category, username, password, url, folder, createdAgo, expiryIn, extra = {}) => ({
  ROWID: sid(400 + n), name, category, username, password, url, notes: extra.notes || '',
  folder_id: folder || '', web_account: extra.web_account || '', owner_id: extra.owner || ME,
  created_time: d(-createdAgo), MODIFIEDTIME: d(-(extra.updatedAgo ?? Math.max(1, Math.floor(createdAgo / 3)))),
  expiry_date: expiryIn === null ? null : d(expiryIn), is_active: extra.active !== false,
});
const passwords = [
  P(1, 'AWS Console', 'Cloud', 'alex.morgan@cred360.io', 'Zq8#vL2!pRt9$mXw', 'https://aws.amazon.com', F.cloud, 165, 45, { notes: 'Root account. MFA device is in the safe.', updatedAgo: 12 }),
  P(2, 'Google Cloud Platform', 'Cloud', 'alex@example.com', 'Gcp@Prod2026!xYz', 'https://console.cloud.google.com', F.cloud, 150, 6, { notes: 'Billing admin.' }),
  P(3, 'Azure Portal', 'Cloud', 'alex@example.com', 'azure_pass_123', 'https://portal.azure.com', F.cloud, 140, -3, { notes: 'Rotate immediately, expired.' }),
  P(4, 'GitHub', 'Dev', 'alexmorgan-dev', 'Gh!t#Hub_Sec7Key9', 'https://github.com', '', 120, null, { web_account: 'alexmorgan-dev' }),
  P(5, 'GitLab CI Token', 'Dev', 'ci-bot', 'glpat-4kF9xQ2LmN8', 'https://gitlab.com', F.dev, 110, 2, { notes: 'Used by the deploy pipeline.' }),
  P(6, 'Docker Hub', 'Dev', 'cred360-ci', 'docker', 'https://hub.docker.com', F.dev, 95, null),
  P(7, 'Figma', 'Design', 'design@cred360.io', 'Fg#Design!2026Tm', 'https://figma.com', F.design, 88, null, { updatedAgo: 4 }),
  P(8, 'Adobe Creative Cloud', 'Design', 'design@cred360.io', 'Adobe2024', 'https://adobe.com', F.design, 70, 20),
  P(9, 'Canva Pro', 'Design', 'brand@cred360.io', 'canva', 'https://canva.com', F.design, 62, null, { active: false }),
  P(10, 'HDFC NetBanking', 'Finance', 'CORP4410', 'Hd#fc$Bank_4410x', 'https://netbanking.hdfcbank.com', F.fin, 48, 20, { notes: 'Corporate banking. Two approvers required.' }),
  P(11, 'Razorpay Dashboard', 'Finance', 'finance@cred360.io', 'Rzp@Live#2026!k', 'https://dashboard.razorpay.com', F.fin, 35, 90),
  P(12, 'LinkedIn Company Page', 'Social', 'marketing@cred360.io', 'Link3dIn!2025', 'https://linkedin.com', '', 30, null),
  P(13, 'X (Twitter)', 'Social', '@cred360_io', 'tweet', 'https://x.com', '', 21, null),
  P(14, 'Production DB (PostgreSQL)', 'Infra', 'pg_admin', 'Pg$Prod#Db_8821!zX', 'postgres://db.internal:5432', F.infra, 14, 25, { notes: 'Read-write. Use the bastion host.' }),
  P(15, 'Cloudflare', 'Infra', 'infra@cred360.io', 'Cf@Edge2026', 'https://dash.cloudflare.com', F.infra, 9, null),
  P(16, 'Jenkins Admin', 'Infra', 'admin', 'jenkins@123', 'https://ci.cred360.io', F.infra, 4, -10),
  P(17, 'Acme Staging Login', 'Dev', 'acme-qa', 'Acm3!Stg#Login44', 'https://staging.acme.example', F.acme, 3, 14),
  // owned by colleagues
  P(30, 'Company Wi-Fi (HQ)', 'Infra', 'cred360-hq', 'W1fi!HQ#Floor4', '', '', 100, null, { owner: U.priya }),
  P(31, 'Notion Workspace', 'Dev', 'rahul.verma@cred360.io', 'Not10n#Team_2026', 'https://notion.so', '', 90, null, { owner: U.rahul }),
  P(32, 'Mailchimp', 'Social', 'sneha.reddy@cred360.io', 'M@ilChimp!9981x', 'https://mailchimp.com', '', 80, null, { owner: U.sneha }),
  P(33, 'Sentry', 'Dev', 'vikram.singh@cred360.io', 'Sntry#Ops_7741!q', 'https://sentry.io', '', 70, null, { owner: U.vikram }),
  P(34, 'Zoho CRM', 'Social', 'priya.sharma@cred360.io', 'Zoh0!CRM#Sales22', 'https://crm.zoho.in', F.mkt, 60, null, { owner: U.priya }),
  P(35, 'Meta Ads Manager', 'Social', 'ads@cred360.io', 'M3ta@Ads!2026p', 'https://business.facebook.com', F.mkt, 55, null, { owner: U.priya }),
  P(36, 'Grafana Admin', 'Infra', 'admin', 'Gr@fana#Dash_5521', 'https://grafana.cred360.io', F.ops, 50, null, { owner: U.vikram }),
  P(37, 'PagerDuty', 'Infra', 'oncall@cred360.io', 'P@ger!Duty#8810', 'https://pagerduty.com', F.alerts, 45, null, { owner: U.vikram }),
];
const pwById = (id) => passwords.find((p) => same(p.ROWID, id));
const mine = (p) => same(p.owner_id, ME);

// ───────────────────────────── teams ─────────────────────────────
const T = { eng: sid(501), design: sid(502), ops: sid(503), fin: sid(504), mkt: sid(505) };
const FULL = { edit: true, delete: true, toggleActive: true, addMember: true };
const NONE = { edit: false, delete: false, toggleActive: false, addMember: false };
const teams = [
  { ROWID: T.eng, name: 'Engineering', description: 'Product engineering: web, mobile and platform.', created_by: U.priya, created_time: d(-300), is_active: true },
  { ROWID: T.design, name: 'Design', description: 'Brand, UX research and product design.', created_by: ME, created_time: d(-250), is_active: true },
  { ROWID: T.ops, name: 'DevOps & Infra', description: 'Cloud, CI/CD, on-call and reliability.', created_by: U.vikram, created_time: d(-210), is_active: true },
  { ROWID: T.fin, name: 'Finance', description: 'Accounts, payments and compliance.', created_by: ME, created_time: d(-150), is_active: true },
  { ROWID: T.mkt, name: 'Marketing', description: 'Campaigns, social and growth.', created_by: U.sneha, created_time: d(-90), is_active: true },
];
const mem = (n, team, user, role, perms) => ({ ROWID: sid(600 + n), team_id: team, user_id: user, role, permissions: perms, joined_time: d(-n) });
const members = [
  mem(1, T.eng, U.priya, 'Admin', FULL), mem(2, T.eng, ME, 'Member', FULL), mem(3, T.eng, U.rahul, 'Member', { ...NONE, edit: true }),
  mem(4, T.eng, U.vikram, 'Member', { ...NONE, addMember: true }), mem(5, T.eng, U.sneha, 'Member', NONE), mem(6, T.eng, U.arjun, 'Member', NONE),
  mem(7, T.design, ME, 'Admin', FULL), mem(8, T.design, U.ananya, 'Member', { ...NONE, edit: true }), mem(9, T.design, U.meera, 'Member', NONE),
  mem(10, T.ops, U.vikram, 'Admin', FULL), mem(11, T.ops, ME, 'Member', FULL), mem(12, T.ops, U.rahul, 'Member', { ...NONE, toggleActive: true }), mem(13, T.ops, U.arjun, 'Member', NONE),
  mem(14, T.fin, ME, 'Admin', FULL), mem(15, T.fin, U.divya, 'Member', { ...NONE, edit: true, addMember: true }), mem(16, T.fin, U.ananya, 'Member', NONE),
  mem(17, T.mkt, U.sneha, 'Admin', FULL), mem(18, T.mkt, ME, 'Member', FULL), mem(19, T.mkt, U.priya, 'Member', { ...NONE, edit: true }), mem(20, T.mkt, U.meera, 'Member', NONE), mem(21, T.mkt, U.karan, 'Member', NONE),
];
const enrichMember = (r) => {
  const u = userById(r.user_id);
  return {
    ROWID: r.ROWID, team_id: r.team_id, user_id: r.user_id, role: r.role || 'Member',
    permissions: { ...r.permissions }, name: nameOf(u), email: u?.email_id || '', profile_image: null,
  };
};
const membersOf = (teamId) => members.filter((x) => same(x.team_id, teamId) && userById(x.user_id)).map(enrichMember);
const myTeamIds = () => members.filter((x) => same(x.user_id, ME)).map((x) => str(x.team_id));
const teamRow = (t) => ({ ...t, created_by_name: nameOf(userById(t.created_by)), created_by_image: null });

// ───────────────────────────── shares ─────────────────────────────
// PasswordShares rows. Folder shares keep the folder id in password_id; shared_with is an email (user) or team id.
const S = (n, pwId, type, sharedWith, perms, expiry, by, extra = {}) => ({
  ROWID: sid(700 + n), password_id: pwId, shared_with: sharedWith, share_type: type, expiry, permissions: perms,
  is_viewed: extra.viewed === undefined ? 'true' : extra.viewed, description: extra.description || '', created_by: by,
  created_time: d(-(extra.ago ?? n * 3)), token: extra.token || '', passphrase: extra.passphrase || '',
});
const shares = [
  // sent by me
  S(1, sid(401), 'user', userByEmail('priya.sharma@cred360.io').email_id, 'view', d(2), ME, { ago: 8 }),
  S(2, sid(407), 'user', userByEmail('ananya.iyer@cred360.io').email_id, 'view,edit', d(10), ME, { ago: 14, viewed: 'false' }),
  S(3, sid(404), 'team', T.eng, 'view,edit', null, ME, { ago: 30 }),
  S(4, sid(410), 'user', userByEmail('divya.menon@cred360.io').email_id, 'view', d(25), ME, { ago: 5 }),
  S(5, sid(403), 'user', userByEmail('karan.patel@cred360.io').email_id, 'view', d(-2), ME, { ago: 20 }),
  S(6, sid(414), 'team', T.ops, 'view,edit,delete', d(60), ME, { ago: 18 }),
  S(7, sid(404), 'external', 'jordan@acme.example', 'view', d(3), ME, { ago: 2, viewed: 'false', token: 'demo-token-1', passphrase: 'maple-tiger-4821' }),
  S(8, F.design, 'folder', T.design, 'view,edit', null, ME, { ago: 40 }),
  S(9, F.fin, 'folder', userByEmail('divya.menon@cred360.io').email_id, 'view', d(40), ME, { ago: 12 }),
  S(10, F.clients, 'external_folder', 'sam@acme.example', 'view', d(7), ME, { ago: 6, token: 'folder-token-1', passphrase: 'cobalt-delta-1170' }),
  S(11, sid(411), 'external', 'accounts@northwind.example', 'view,edit', d(-6), ME, { ago: 25, token: 'demo-token-2', passphrase: 'amber-nova-3305' }),
  // received by me
  S(20, sid(430), 'user', MY_EMAIL(), 'view', d(30), U.priya, { ago: 9, viewed: 'false' }),
  S(21, sid(431), 'user', MY_EMAIL(), 'view,edit', null, U.rahul, { ago: 22 }),
  S(22, sid(432), 'team', T.mkt, 'view', null, U.sneha, { ago: 33 }),
  S(23, sid(433), 'team', T.eng, 'view,edit,delete', d(90), U.vikram, { ago: 16 }),
  S(24, F.mkt, 'folder', MY_EMAIL(), 'view,edit', null, U.priya, { ago: 26 }),
  S(25, F.ops, 'folder', MY_EMAIL(), 'view', d(45), U.vikram, { ago: 13, viewed: 'false' }),
];
const shareItemName = (s) => {
  const isF = s.share_type === 'folder' || s.share_type === 'external_folder';
  return isF ? folders.find((f) => same(f.ROWID, s.password_id))?.name || '' : pwById(s.password_id)?.name || '';
};
const shareActive = (s) => !s.expiry || utcMs(s.expiry) > Date.now();
const sentShares = () => shares.filter((s) => same(s.created_by, ME));

// descendants of a folder (incl. itself)
const descendantFolderIds = (rootId) => {
  const out = [str(rootId)];
  for (let i = 0; i < out.length; i++) folders.filter((f) => same(f.parent_folder_id, out[i])).forEach((f) => out.push(str(f.ROWID)));
  return out;
};

// ───────────────────────────── external users ─────────────────────────────
const ext = (n, name, email, company, status, notes, first, last, fav, by = ME) => ({
  ROWID: sid(800 + n), name, email, domain: domainOf(email), company, status, notes,
  first_shared_time: d(-first), last_shared_time: d(-last), created_by: by, CREATORID: by, is_favorite: fav,
});
const extUsers = [
  ext(1, 'Jordan Blake', 'jordan@acme.example', 'Acme Corp', 'active', 'Primary contact for the Acme rollout.', 40, 2, true),
  ext(2, 'Sam Carter', 'sam@acme.example', 'Acme Corp', 'active', 'Acme finance lead.', 30, 6, false),
  ext(3, 'Northwind Accounts', 'accounts@northwind.example', 'Northwind Traders', 'active', 'Quarterly audit access.', 70, 25, false),
  ext(4, 'Lena Fischer', 'lena@studiobloom.example', 'Studio Bloom', 'blocked', 'Contract ended. Access blocked.', 120, 90, false),
  ext(5, 'Rohit Kapoor', 'rohit@freelance.example', '', 'active', 'Freelance designer.', 15, 15, true),
  ext(6, 'Mei Tanaka', 'mei@globex.example', 'Globex Corp', 'active', 'Shared by Priya.', 25, 10, false, U.priya),
];

// ───────────────────────────── activity logs ─────────────────────────────
const L = (n, action, email, details, mins, pwId = '') => ({
  ROWID: sid(900 + n), action, user_id: userByEmail(email)?.user_id || '', user_email: email, password_id: pwId, details,
  created_time: m(-mins),
});
const E = { alex: 'alex@example.com', priya: 'priya.sharma@cred360.io', rahul: 'rahul.verma@cred360.io', vikram: 'vikram.singh@cred360.io', sneha: 'sneha.reddy@cred360.io', ananya: 'ananya.iyer@cred360.io', meera: 'meera.nair@cred360.io' };
const logs = [
  L(1, 'Password created', E.alex, 'Created password: Acme Staging Login', 35, sid(417)),
  L(2, 'Password shared', E.alex, '"AWS Console" shared with Priya Sharma (view)', 95, sid(401)),
  L(3, 'External share created', E.alex, '"GitHub" shared externally with jordan@acme.example', 180, sid(404)),
  L(4, 'External share viewed', '', '"GitHub" viewed by external user', 210, sid(404)),
  L(5, 'Password updated', E.priya, 'Updated password: Zoho CRM', 260, sid(434)),
  L(6, 'Member added', E.vikram, 'Added Arjun Mehta to team "DevOps & Infra"', 340),
  L(7, 'Folder shared', E.alex, 'Folder "Design Studio" shared with team Design', 460),
  L(8, 'Password deleted', E.rahul, 'Deleted password: Old Jira Login', 700),
  L(9, 'Share revoked', E.alex, 'Revoked access to "Azure Portal" for Karan Patel', 900, sid(403)),
  L(10, 'User invited', E.alex, 'Invited Divya Menon (divya.menon@cred360.io) as Admin', 1300),
  L(11, 'Team created', E.sneha, 'Created team: Marketing', 1700),
  L(12, 'Role changed', E.alex, 'Changed Vikram Singh from Employee to Team Lead', 2400),
  L(13, 'Password created', E.sneha, 'Created password: Mailchimp', 2900, sid(432)),
  L(14, 'Password shared', E.sneha, '"Mailchimp" shared with the team "Marketing" (view)', 2950, sid(432)),
  L(15, 'Folder created', E.priya, 'Created folder: Marketing Accounts', 3600),
  L(16, 'Password updated', E.alex, 'Updated password: Figma', 4300, sid(407)),
  L(17, 'External share viewed', '', '"Client Projects" viewed by external user', 5200),
  L(18, 'Category created', E.alex, 'Created category: Infra', 6100),
  L(19, 'Password activated', E.alex, 'Canva Pro marked as inactive', 7200, sid(409)),
  L(20, 'Share updated', E.vikram, '"Sentry" access updated for Engineering (view, edit, delete)', 8600, sid(433)),
  L(21, 'User disabled', E.alex, 'Disabled karan.patel@cred360.io', 10000),
  L(22, 'Password created', E.alex, 'Created password: Cloudflare', 12500, sid(415)),
  L(23, 'Member removed', E.priya, 'Removed Meera Nair from team "Engineering"', 15000),
  L(24, 'Password created', E.rahul, 'Created password: Notion Workspace', 18500, sid(431)),
  L(25, 'Folder updated', E.alex, 'Renamed folder to: Cloud Accounts', 22000),
  L(26, 'External share created', E.alex, '"Client Projects" shared externally with sam@acme.example', 30000),
  L(27, 'Password deleted', E.alex, 'Deleted password: Legacy FTP', 41000),
  L(28, 'User invited', E.vikram, 'Invited Arjun Mehta (arjun.mehta@cred360.io) as Intern', 60000),
];
// Extra day-by-day activity (last 30 days, busier recently) so the Analytics waves have a realistic shape.
{
  const ACT = [
    ['Password created', 'Created password: Staging DB'], ['Password shared', '"Figma" shared with Design team (view)'],
    ['Password updated', 'Updated password: Slack'], ['External share viewed', '"GitHub" viewed by external user'],
    ['Folder shared', 'Folder "Cloud Accounts" shared with Engineering'], ['Password viewed', 'Viewed password: AWS Console'],
    ['Password created', 'Created password: Grafana'], ['Share revoked', 'Revoked access to "Sentry" for Rahul Verma'],
    ['Password shared', '"Cloudflare" shared with Vikram Singh (view, edit)'], ['Password deleted', 'Deleted password: Old VPN'],
  ];
  const EM = [E.alex, E.priya, E.rahul, E.vikram, E.sneha, E.ananya, E.meera, E.alex, E.priya];
  for (let i = 0; i < 90; i += 1) {
    const day = Math.floor(30 * Math.pow(((i * 37) % 90) / 90, 1.35));
    const mins = day * 1440 + ((i * 173) % 1300) + 20;
    const [action, details] = ACT[i % ACT.length];
    logs.push(L(100 + i, action, EM[i % EM.length], details, mins));
  }
}

// ───────────────────────────── notifications (my copies) ─────────────────────────────
const N = (n, type, title, details, actor, refName, mins, read = false) => ({
  ROWID: sid(1000 + n), type, is_read: read, created_time: m(-mins),
  message: JSON.stringify({ title, details, actor_name: actor ? nameOf(userById(actor)) : '', actor_id: actor || '', ref_name: refName, ref_id: sid(1100 + n), scope: 'you' }),
});
const notifications = [
  N(1, 'password_shared', 'Password shared with you', 'Priya Sharma shared "Company Wi-Fi (HQ)" with you (view only)', U.priya, 'Company Wi-Fi (HQ)', 14),
  N(2, 'folder_shared', 'Folder shared with you', 'Vikram Singh shared the folder "Ops Runbooks" with you (view)', U.vikram, 'Ops Runbooks', 55),
  N(3, 'member_added', 'Added to team', 'Sneha Reddy added you to the team "Marketing"', U.sneha, 'Marketing', 130),
  N(4, 'external_share_viewed', 'External share opened', 'jordan@acme.example opened "GitHub"', null, 'GitHub', 210),
  N(5, 'permissions_updated', 'Team permissions updated', 'Priya Sharma updated your permissions in "Engineering": Edit team, Delete team', U.priya, 'Engineering', 480, true),
  N(6, 'password_updated', 'Password updated', 'Rahul Verma updated "Notion Workspace"', U.rahul, 'Notion Workspace', 900, true),
  N(7, 'user_invited', 'User invited', 'Vikram Singh invited Arjun Mehta (arjun.mehta@cred360.io) as Intern', U.vikram, 'Arjun Mehta', 1500),
  N(8, 'role_changed', 'Role changed', 'Alex Morgan changed Vikram Singh to Team Lead', ME, 'Vikram Singh', 2400, true),
  N(9, 'external_share_locked', 'External link locked', 'Too many wrong passphrase attempts on "Production DB (PostgreSQL)"', null, 'Production DB (PostgreSQL)', 3100),
  N(10, 'team_created', 'Team created', 'Sneha Reddy created the team "Marketing"', U.sneha, 'Marketing', 4000, true),
];

// ───────────────────────────── team chat ─────────────────────────────
const messages = [];
const reads = (team, except = []) => members.filter((x) => same(x.team_id, team) && !except.includes(str(x.user_id))).map((x) => str(x.user_id)).join(',');
const addMsg = (team, sender, type, message, mins, extra = {}) => {
  const row = {
    ROWID: newId(), team_id: team, sender_id: sender, sender_name: nameOf(userById(sender)), message, message_type: type,
    read_by: extra.read_by ?? reads(team), created_time: m(-mins), CREATEDTIME: m(-mins), ...extra.cols,
  };
  messages.push(row);
  return row;
};
const addEvt = (team, sender, payload, mins) => addMsg(team, sender, 'evt', JSON.stringify(payload), mins);
(() => {
  const t = T.eng;
  addMsg(t, U.priya, 'text', 'Morning team! Sprint 24 planning is at 11:00 today.', 1560);
  const m2 = addMsg(t, U.rahul, 'text', 'Staging deploy finished. Smoke tests are green ✅', 1500);
  const m3 = addMsg(t, ME, 'text', 'Nice. Can someone rotate the staging DB credentials? They expire next week.', 1490);
  addMsg(t, U.vikram, 'rich', JSON.stringify({ x: "On it. I'll update the vault entry after lunch.", r: m3.ROWID }), 1480);
  addEvt(t, ME, { o: 'react', t: m2.ROWID, e: '👍' }, 1475);
  addEvt(t, U.priya, { o: 'react', t: m2.ROWID, e: '🎉' }, 1470);
  const poll = addMsg(t, U.sneha, 'poll', JSON.stringify({ q: 'Where should we hold the retro?', o: ['Office, 4th floor', 'Zoom', 'Cafeteria'], m: 0 }), 900);
  addEvt(t, ME, { o: 'vote', t: poll.ROWID, i: [0] }, 880);
  addEvt(t, U.priya, { o: 'vote', t: poll.ROWID, i: [0] }, 870);
  addEvt(t, U.rahul, { o: 'vote', t: poll.ROWID, i: [1] }, 860);
  const m6 = addMsg(t, U.priya, 'text', '**Reminder:** never paste secrets in chat. Share them from the vault with `Share` and pick a *user* or *team*.', 600);
  addEvt(t, U.priya, { o: 'pin', t: m6.ROWID }, 598);
  const m7 = addMsg(t, U.rahul, 'pdf', 'Release checklist for Friday', 300, { cols: { file_id: 'demo-file-1', file_name: 'Release-checklist-v3.pdf', file_size: '184320' } });
  addMsg(t, ME, 'text', 'Thanks Rahul! Added it to the team folder.', 290);
  addMsg(t, U.vikram, 'rich', JSON.stringify({ x: '+1, looks good to me', th: m7.ROWID }), 280);
  addMsg(t, U.sneha, 'text', 'Anyone seen the new AWS cost report?', 120);
  addMsg(t, ME, 'text', "Sharing it in the Cloud Accounts folder shortly.", 110);
  addMsg(t, U.priya, 'text', 'Stand-up in 5 minutes 🚀', 4, { read_by: reads(t, [ME]) });

  addMsg(T.design, U.ananya, 'text', 'Uploaded the new brand palette to Figma.', 700);
  addMsg(T.design, ME, 'text', 'Looks great. Can you share the Adobe login with Meera?', 690);
  addMsg(T.design, U.meera, 'text', 'Thanks, I will request access from the vault.', 660);
  addMsg(T.ops, U.vikram, 'text', 'On-call rotation changes start Monday. Check PagerDuty.', 820);
  addMsg(T.ops, U.rahul, 'text', 'Grafana alerts are noisy, I will tune thresholds today.', 700);
  addMsg(T.ops, ME, 'text', 'Prod DB password rotates in 25 days, remember to update the runbook.', 400);
  addMsg(T.fin, ME, 'text', 'Razorpay payout reconciliation is due Friday.', 1000);
  addMsg(T.fin, U.divya, 'text', 'On it. I have view access to the HDFC login now.', 950);
  addMsg(T.mkt, U.sneha, 'text', 'Q4 campaign assets are in the shared Marketing folder.', 1300);
  addMsg(T.mkt, U.priya, 'text', 'Mailchimp credentials updated, check the vault.', 1200);
  addMsg(T.mkt, ME, 'text', 'Great, thanks both.', 1190);
})();

// ───────────────────────────── routing ─────────────────────────────
const routes = [];
const R = (method, pattern, fn) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:[A-Za-z]+/g, (k) => { keys.push(k.slice(1)); return '([^/]+)'; }) + '/?$');
  routes.push({ method, re, keys, fn });
};
const ok = (extra = {}) => ({ success: true, ...extra });

// auth / profile
R('GET', '/api/userinfo', () => ok({ user: catalystUser(me()) }));
R('POST', '/api/auth/reset-password', () => ok({ message: 'Password reset email sent' }));
R('GET', '/api/profile/info', () => ok({ profileImage: null }));
R('PUT', '/api/profile/update', ({ body }) => {
  if (body.name) { const parts = str(body.name).trim().split(/\s+/); me().first_name = parts[0]; if (parts.length > 1) me().last_name = parts.slice(1).join(' '); }
  return ok({ message: 'Profile updated successfully' });
});
R('POST', '/api/profile/upload', () => ok({ fileId: 'demo-profile-image' }));

// dashboard (computed from the in-memory data)
R('GET', '/api/dashboard', () => {
  const my = passwords.filter(mine);
  const sent = sentShares();
  const expiredShares = sent.filter((s) => s.expiry && utcMs(s.expiry) < Date.now()).length;
  const buckets = []; const monthly = new Map();
  for (let i = 5; i >= 0; i--) {
    const dt = new Date(); dt.setMonth(dt.getMonth() - i, 1);
    const key = `${dt.getFullYear()}-${dt.getMonth()}`;
    buckets.push({ key, label: dt.toLocaleString('default', { month: 'short' }) }); monthly.set(key, 0);
  }
  my.forEach((p) => { const dt = new Date(utcMs(p.created_time)); const k = `${dt.getFullYear()}-${dt.getMonth()}`; if (monthly.has(k)) monthly.set(k, monthly.get(k) + 1); });
  const monthlyData = buckets.map(({ key, label }) => ({ name: label, Passwords: monthly.get(key) }));

  const counts = { team: 0, user: 0, external: 0, folder: 0 };
  const teamCounts = {};
  sent.forEach((s) => {
    const t = s.share_type === 'external_folder' ? 'external' : s.share_type;
    if (t in counts) counts[t]++;
    if (s.share_type === 'team') teamCounts[s.shared_with] = (teamCounts[s.shared_with] || 0) + 1;
  });
  const shareTypeData = [
    { name: 'Team shares', value: counts.team }, { name: 'User shares', value: counts.user },
    { name: 'External shares', value: counts.external }, { name: 'Folder shares', value: counts.folder },
  ];
  let strong = 0, moderate = 0, weak = 0;
  my.forEach((p) => { const s = strengthOf(p.password); if (s === 'strong') strong++; else if (s === 'moderate') moderate++; else weak++; });
  const total = my.length || 1;
  const score = Math.min(Math.round((strong * 100 + moderate * 50) / total), 100);
  const recentPasswords = [...my].sort((a, b) => utcMs(b.created_time) - utcMs(a.created_time)).slice(0, 6)
    .map((p) => ({ ...p, strength: strengthOf(p.password) }));
  const teamData = teams.map((t) => ({ name: t.name, count: teamCounts[str(t.ROWID)] || 0 })).sort((a, b) => b.count - a.count).slice(0, 5);
  const recommendations = [];
  if (weak > 0) recommendations.push({ id: 'weak-passwords', severity: 'high', text: `${weak} weak password${weak > 1 ? 's' : ''} detected`, action: 'Review weak passwords', link: '/passwords?filter=weak' });
  if (expiredShares > 0) recommendations.push({ id: 'expired-shares', severity: 'medium', text: `${expiredShares} expired share${expiredShares > 1 ? 's' : ''} still active`, action: 'Revoke expired shares', link: '/shares?filter=expired' });
  if (moderate > 0 && total > 3) recommendations.push({ id: 'moderate-passwords', severity: 'low', text: `${moderate} password${moderate > 1 ? 's' : ''} could be stronger`, action: 'Strengthen passwords', link: '/passwords?filter=moderate' });
  const thisM = monthlyData[5].Passwords, lastM = monthlyData[4].Passwords;
  const passwordDelta = lastM === 0 ? (thisM > 0 ? 100 : 0) : Math.round(((thisM - lastM) / lastM) * 100);
  return ok({
    isAdmin: true,
    stats: { totalPasswords: my.length, sharedPasswords: sent.length, expiredShares, totalTeams: teams.length, totalFolders: folders.filter((f) => same(f.owner_id, ME)).length, totalUsers: users.length, passwordDelta },
    recentPasswords, monthlyData, shareTypeData, healthData: { score, strong, moderate, weak }, teamData, recommendations,
  });
});

// categories
R('GET', '/api/categories', () => ok({ data: categories.map((c) => ({ ...c, created_by_name: nameOf(userById(c.created_by)) })) }));
R('POST', '/api/categories', ({ body }) => {
  const row = { ROWID: newId(), name: str(body.name).trim(), color: body.color || '#7c3aed', icon: body.icon || 'tag', created_by: ME, created_time: d(0) };
  if (!categories.some((c) => c.name.toLowerCase() === row.name.toLowerCase())) categories.push(row);
  return ok({ data: row });
});
R('PUT', '/api/categories/:id', ({ params, body }) => {
  const c = categories.find((x) => same(x.ROWID, params.id));
  if (c) { const old = c.name; Object.assign(c, { name: str(body.name).trim() || c.name, color: body.color || c.color, icon: body.icon || c.icon }); passwords.forEach((p) => { if (p.category === old) p.category = c.name; }); }
  return ok({ data: c || null });
});
R('DELETE', '/api/categories/:id', ({ params }) => { const i = categories.findIndex((x) => same(x.ROWID, params.id)); if (i >= 0) categories.splice(i, 1); return ok(); });

// passwords
const pwOut = (p) => ({ ...p });
// favourites + breach check (preview: favourites in memory; "leaked" = the weak demo passwords)
const favIds = new Set([sid(401), sid(413)]);
R('GET', '/api/passwords/favorites', () => {
  const data = [...favIds].map((id) => pwById(id)).filter(Boolean).map((p) => ({ ...pwOut(p), strength: strengthOf(p.password), is_owner: mine(p) }));
  return ok({ ids: data.map((p) => str(p.ROWID)), data });
});
R('PUT', '/api/passwords/:id/favorite', ({ params, body }) => {
  if (body && body.favorite === true) favIds.add(str(params.id)); else favIds.delete(str(params.id));
  return ok({ favorite: favIds.has(str(params.id)) });
});
R('POST', '/api/passwords/breach-check', () => {
  const my = passwords.filter(mine);
  const breached = {};
  my.forEach((p, i) => { if (strengthOf(p.password) === 'weak') breached[str(p.ROWID)] = 1200 + i * 3817; });
  return ok({ checked: my.length, breached, checked_at: new Date().toISOString() });
});

R('GET', '/api/passwords/expiring', ({ query }) => {
  const win = Math.min(Math.max(parseInt(query.days, 10) || 30, 1), 365);
  const data = passwords.filter(mine).filter((p) => p.expiry_date && utcMs(p.expiry_date) < Date.now() + win * DAY)
    .map((p) => ({ ...pwOut(p), diffDays: Math.ceil((utcMs(p.expiry_date) - Date.now()) / DAY), expiryDate: p.expiry_date }))
    .sort((a, b) => a.diffDays - b.diffDays);
  return ok({ data });
});
R('GET', '/api/passwords', () => ok({ data: passwords.filter(mine).sort((a, b) => utcMs(b.created_time) - utcMs(a.created_time)).map(pwOut) }));
R('GET', '/api/passwords/:id', ({ params }) => { const p = pwById(params.id); return p ? ok({ data: pwOut(p) }) : ok({ data: null }); });
R('POST', '/api/passwords', ({ body }) => {
  const row = {
    ROWID: newId(), name: body.name, category: body.category || 'General', username: body.username || '', password: body.password || '',
    url: body.url || '', notes: body.notes || '', folder_id: body.folder_id || '', web_account: body.web_account || '',
    owner_id: ME, created_time: d(0), MODIFIEDTIME: d(0), expiry_date: body.expiry_date || null, is_active: true,
  };
  passwords.push(row);
  logs.unshift(L(Date.now() % 1e6, 'Password created', MY_EMAIL(), `Created password: ${row.name}`, 0, row.ROWID));
  return ok({ data: row });
});
R('PUT', '/api/passwords/:id/toggle-active', ({ params }) => {
  const p = pwById(params.id); if (p) p.is_active = isFalse(p.is_active) ? true : !(p.is_active === true || p.is_active === 'true');
  return ok({ data: { ROWID: params.id, is_active: p ? p.is_active : true } });
});
R('PUT', '/api/passwords/:id', ({ params, body }) => {
  const p = pwById(params.id);
  if (p) {
    ['name', 'category', 'username', 'password', 'url', 'notes', 'folder_id', 'web_account'].forEach((k) => { if (body[k] !== undefined) p[k] = body[k]; });
    p.expiry_date = body.expiry_date || null; p.MODIFIEDTIME = d(0);
  }
  return ok({ data: p || null, notify_to: [] });
});
R('DELETE', '/api/passwords/:id', ({ params }) => {
  const i = passwords.findIndex((x) => same(x.ROWID, params.id)); if (i >= 0) passwords.splice(i, 1);
  for (let k = shares.length - 1; k >= 0; k--) if (same(shares[k].password_id, params.id) && !/folder/.test(shares[k].share_type)) shares.splice(k, 1);
  return ok({ notify_to: [] });
});

// folders
R('GET', '/api/folders-with-passwords', () => ok({
  folders: folders.filter((f) => same(f.owner_id, ME)).map((f) => ({ ...f })),
  passwords: passwords.filter(mine).sort((a, b) => utcMs(b.created_time) - utcMs(a.created_time)).map(pwOut),
}));
R('POST', '/api/folders', ({ body }) => {
  const row = { ROWID: newId(), name: body.name, parent_folder_id: body.parent_folder_id || '', owner_id: ME, created_time: d(0), is_active: true };
  folders.push(row); return ok({ data: row });
});
R('PUT', '/api/folders/:id/toggle-active', ({ params }) => {
  const f = folders.find((x) => same(x.ROWID, params.id)); if (f) f.is_active = isFalse(f.is_active) ? true : !(f.is_active === true || f.is_active === 'true');
  return ok({ data: { ROWID: params.id, is_active: f ? f.is_active : true } });
});
R('PUT', '/api/folders/:id', ({ params, body }) => {
  const f = folders.find((x) => same(x.ROWID, params.id));
  if (f) { if (body.name) f.name = body.name; f.parent_folder_id = body.parent_folder_id || ''; }
  return ok({ data: f || null, notify_to: [] });
});
R('DELETE', '/api/folders/:id', ({ params }) => {
  const ids = descendantFolderIds(params.id);
  for (let i = folders.length - 1; i >= 0; i--) if (ids.includes(str(folders[i].ROWID))) folders.splice(i, 1);
  for (let i = passwords.length - 1; i >= 0; i--) if (ids.includes(str(passwords[i].folder_id))) passwords.splice(i, 1);
  for (let i = shares.length - 1; i >= 0; i--) if (/folder/.test(shares[i].share_type) && ids.includes(str(shares[i].password_id))) shares.splice(i, 1);
  return ok({ notify_to: [] });
});

// shares
const shareLabel = (s) => {
  const isF = s.share_type === 'folder' || s.share_type === 'external_folder';
  const looksLikeId = !str(s.shared_with).includes('@');
  if (s.share_type === 'team' || (isF && looksLikeId)) return teams.find((t) => same(t.ROWID, s.shared_with))?.name || `Team #${s.shared_with}`;
  if (s.share_type === 'user' || (isF && !looksLikeId)) return nameOf(userByEmail(s.shared_with)) !== 'Unknown' ? nameOf(userByEmail(s.shared_with)) : s.shared_with;
  return s.shared_with;
};
R('GET', '/api/shares/my', () => ok({
  data: sentShares().sort((a, b) => utcMs(b.created_time) - utcMs(a.created_time)).map((s) => {
    const isF = s.share_type === 'folder' || s.share_type === 'external_folder';
    const item = isF ? folders.find((f) => same(f.ROWID, s.password_id)) : pwById(s.password_id);
    return {
      ROWID: s.ROWID, password_id: s.password_id, shared_with: s.shared_with, shared_with_label: shareLabel(s), share_type: s.share_type,
      expiry: s.expiry, is_viewed: s.is_viewed, description: s.description, created_time: s.created_time,
      is_expired: s.expiry ? utcMs(s.expiry) < Date.now() : false, permissions: permArr(s.permissions),
      item_is_active: !isFalse(item?.is_active), password_name: !isF ? item?.name || '' : '', folder_name: isF ? item?.name || '' : '',
    };
  }),
}));
R('DELETE', '/api/shares/expired/mine', () => {
  let removed = 0;
  for (let i = shares.length - 1; i >= 0; i--) if (same(shares[i].created_by, ME) && shares[i].expiry && utcMs(shares[i].expiry) < Date.now()) { shares.splice(i, 1); removed++; }
  return ok({ removed });
});
R('DELETE', '/api/shares/:id/revoke', ({ params }) => { const i = shares.findIndex((s) => same(s.ROWID, params.id)); if (i >= 0) shares.splice(i, 1); return ok({ notify_to: [] }); });
R('POST', '/api/shares/mark-viewed', () => ok());
R('GET', '/api/shares/received', () => {
  const tIds = myTeamIds();
  const rel = shares.filter((s) => (s.share_type === 'user' ? str(s.shared_with).toLowerCase() === MY_EMAIL().toLowerCase() : s.share_type === 'team' && tIds.includes(str(s.shared_with)))
    && !same(s.created_by, ME) && shareActive(s));
  return ok({
    data: rel.map((s) => {
      const p = pwById(s.password_id); if (!p) return null;
      const off = isFalse(p.is_active);
      return {
        share_id: s.ROWID, password_id: p.ROWID, folder_id: p.folder_id || '', name: p.name, category: p.category, username: p.username,
        password: off ? null : p.password, url: p.url, notes: off ? null : p.notes, expiry: s.expiry, permissions: off ? [] : permArr(s.permissions),
        is_active: !off, shared_by_name: nameOf(userById(s.created_by)), shared_by_image: null,
      };
    }).filter(Boolean),
  });
});
R('GET', '/api/shares/folders/received', () => {
  const rel = shares.filter((s) => s.share_type === 'folder' && str(s.shared_with).toLowerCase() === MY_EMAIL().toLowerCase() && !same(s.created_by, ME) && shareActive(s));
  return ok({
    data: rel.map((s) => {
      const f = folders.find((x) => same(x.ROWID, s.password_id));
      const active = !isFalse(f?.is_active);
      const ids = descendantFolderIds(s.password_id);
      const pws = active ? passwords.filter((p) => ids.includes(str(p.folder_id))).map((p) => ({ ...p, password: isFalse(p.is_active) ? null : p.password, notes: isFalse(p.is_active) ? null : p.notes })) : [];
      return {
        share_id: s.ROWID, folder_id: s.password_id, folder_name: f?.name || 'Shared Folder', share_type: s.share_type, shared_with: s.shared_with,
        expiry: s.expiry, permissions: active ? permArr(s.permissions) : [], shared_by: s.created_by, password_count: pws.length, is_active: active, passwords: pws,
      };
    }),
  });
});
const upsertShare = (itemId, type, sharedWith, body) => {
  const ex = shares.find((s) => same(s.password_id, itemId) && s.share_type === type && same(s.shared_with, sharedWith) && same(s.created_by, ME));
  if (ex) { ex.permissions = permStr(body.permissions); ex.expiry = body.expiry || null; return { row: ex, updated: true }; }
  const row = {
    ROWID: newId(), password_id: str(itemId), shared_with: sharedWith, share_type: type, expiry: body.expiry || null, permissions: permStr(body.permissions),
    is_viewed: false, description: body.description || '', created_by: ME, created_time: d(0), token: '', passphrase: '',
  };
  shares.push(row); return { row, updated: false };
};
R('POST', '/api/shares/folder', ({ body }) => { const { row, updated } = upsertShare(body.folder_id, 'folder', body.shared_with, body); return ok({ data: row, updated, notify_to: [] }); });
R('POST', '/api/shares/external/folder', ({ body }) => externalShare(body.folder_id, 'external_folder', body));
R('POST', '/api/shares/external', ({ body }) => externalShare(body.password_id, 'external', body));
R('POST', '/api/shares', ({ body }) => { const { row, updated } = upsertShare(body.password_id, body.share_type === 'team' ? 'team' : 'user', body.shared_with, body); return ok({ data: row, updated, notify_to: [] }); });
function externalShare(itemId, type, body) {
  const email = str(body.client_email).trim().toLowerCase();
  const token = type === 'external_folder' ? `folder-${randHex(24)}` : randHex(32);
  const passphrase = body.passphrase || makePassphrase();
  shares.push({
    ROWID: newId(), password_id: str(itemId), shared_with: email, share_type: type, expiry: body.expiry || null, permissions: permStr(body.permissions),
    is_viewed: false, description: body.description || '', created_by: ME, created_time: d(0), token, passphrase,
  });
  if (email && !extUsers.some((u) => u.email.toLowerCase() === email)) {
    extUsers.push({ ROWID: newId(), name: '', email, domain: domainOf(email), company: '', status: 'active', notes: '', first_shared_time: d(0), last_shared_time: d(0), created_by: ME, CREATORID: ME, is_favorite: false });
  }
  return ok({ token, passphrase, email_sent: true });
}

// public (external) share flow. Any token works; tokens starting with "folder" open a folder share.
const publicToken = (t) => str(t).startsWith('folder');
R('GET', '/api/shares/validate/:token', ({ params }) => ok({
  share: { ROWID: sid(799), password_id: sid(404), description: 'Shared securely via CRED 360 (preview)', expiry: d(1), is_viewed: false, share_type: publicToken(params.token) ? 'external_folder' : 'external' },
}));
R('POST', '/api/shares/verify-passphrase', ({ body }) => {
  if (publicToken(body.token)) {
    const ids = descendantFolderIds(F.clients);
    const pws = passwords.filter((p) => ids.includes(str(p.folder_id)));
    return ok({
      share_type: 'external_folder', folder_name: 'Client Projects', expiry: d(7), permissions: ['view', 'edit'],
      passwords: (pws.length ? pws : [passwords[0]]).map((p) => ({ ROWID: p.ROWID, name: p.name, username: p.username, password: p.password, url: p.url, notes: p.notes, category: p.category })),
    });
  }
  const p = pwById(sid(404)) || passwords[0];
  return ok({ share_type: 'password', expiry: d(1), permissions: ['view', 'edit'], password: { name: p.name, username: p.username, password: p.password, url: p.url, notes: p.notes, expiry: d(1) } });
});
R('PUT', '/api/external/password/:token', () => ok());
R('POST', '/api/external/password/:token/delete', () => ok());
R('GET', '/api/shares/unread-counts', () => ok({ passwords: 2, folders: 1, data: { passwords: 2, folders: 1 } }));
R('GET', '/api/unread-counts', () => ok({ passwords: 2, folders: 1, data: { passwords: 2, folders: 1 } }));

// users / roles
R('GET', '/api/users', () => ok({ data: users.map(formatUser) }));
R('GET', '/api/roles', () => {
  const counts = {}; users.forEach((u) => { counts[u.role] = (counts[u.role] || 0) + 1; });
  return {
    success: true,
    roles: ROLES.map((name) => ({ name, description: ROLE_DESC[name], permissions: ROLE_PERMISSIONS[name], users: counts[name] || 0 })),
    permissions: PERMISSIONS,
    me: { role: me().role, permissions: ROLE_PERMISSIONS[me().role], assignable: ['Admin', 'Team Lead', 'Employee', 'Intern'] },
  };
});
R('POST', '/api/users/invite', ({ body }) => {
  const email = str(body.email).trim().toLowerCase();
  const u = { user_id: newId(), first_name: str(body.first_name).trim(), last_name: str(body.last_name).trim(), email_id: email, role: body.role || 'Employee', status: 'ACTIVE', is_confirmed: false, created_time: d(0) };
  if (!userByEmail(email)) users.push(u);
  (body.team_ids || []).forEach((tid) => members.push({ ROWID: newId(), team_id: str(tid), user_id: u.user_id, role: 'Member', permissions: { ...NONE }, joined_time: d(0) }));
  return ok({ message: 'Invitation sent successfully', data: { user_id: u.user_id, name: nameOf(u), email, role: u.role }, role_note: null, notify_to: [] });
});
R('PUT', '/api/users/:id/status', ({ params, body }) => { const u = userById(params.id); if (u) u.status = String(body.status).toUpperCase() === 'DISABLE' ? 'DISABLE' : 'ACTIVE'; return ok({ notify_to: [] }); });
R('PUT', '/api/users/:id/role', ({ params, body }) => { const u = userById(params.id); if (u && body.role) u.role = body.role; return ok({ notify_to: [] }); });
R('PUT', '/api/users/:id', ({ params, body }) => {
  const u = userById(params.id);
  if (u) { ['first_name', 'last_name'].forEach((k) => { if (body[k] !== undefined) u[k] = body[k]; }); if (body.role) u.role = body.role; }
  return ok({ notify_to: [] });
});
R('DELETE', '/api/users/:id', ({ params }) => {
  const i = users.findIndex((u) => same(u.user_id, params.id)); if (i >= 0) users.splice(i, 1);
  for (let k = members.length - 1; k >= 0; k--) if (same(members[k].user_id, params.id)) members.splice(k, 1);
  return ok({ notify_to: [] });
});
R('GET', '/api/users/:id/analytics', ({ params }) => {
  const u = userById(params.id); if (!u) return { success: false, error: 'User not found' };
  const pws = passwords.filter((p) => same(p.owner_id, u.user_id));
  const fl = folders.filter((f) => same(f.owner_id, u.user_id));
  const tIds = members.filter((x) => same(x.user_id, u.user_id)).map((x) => str(x.team_id));
  const given = shares.filter((s) => same(s.created_by, u.user_id));
  const received = shares.filter((s) => ['user', 'folder'].includes(s.share_type) && str(s.shared_with).toLowerCase() === u.email_id.toLowerCase());
  const managed = extUsers.filter((x) => same(x.created_by, u.user_id));
  const breakdown = { user: 0, team: 0, folder: 0, external: 0, external_folder: 0 };
  given.forEach((s) => { if (s.share_type in breakdown) breakdown[s.share_type]++; });
  let strong = 0, moderate = 0, weak = 0;
  pws.forEach((p) => { const s = strengthOf(p.password); if (s === 'strong') strong++; else if (s === 'moderate') moderate++; else weak++; });
  const expiring = pws.filter((p) => p.expiry_date).map((p) => ({ ...p, password: undefined, diffDays: Math.ceil((utcMs(p.expiry_date) - Date.now()) / DAY) }))
    .filter((p) => p.diffDays <= 30).sort((a, b) => a.diffDays - b.diffDays).slice(0, 10);
  return ok({
    analytics: {
      user: { ROWID: u.user_id, name: nameOf(u), email: u.email_id, role: u.role, profile_image: null },
      stats: {
        totalPasswords: pws.length, totalFolders: fl.length, totalTeams: tIds.length, sharesGiven: given.length, sharesReceived: received.length,
        externalUsersManaged: managed.length, activeShares: given.filter(shareActive).length, expiredShares: given.filter((s) => !shareActive(s)).length,
      },
      passwordHealth: { strong, moderate, weak, total: pws.length },
      passwords: pws.slice(0, 50).map((p) => ({ ROWID: p.ROWID, name: p.name, category: p.category, folder_id: p.folder_id, created_time: p.created_time, expiry_date: p.expiry_date })),
      folders: fl.map((f) => ({ ROWID: f.ROWID, name: f.name, parent_folder_id: f.parent_folder_id })),
      teams: teams.filter((t) => tIds.includes(str(t.ROWID))).map((t) => ({ ROWID: t.ROWID, name: t.name, description: t.description })),
      externalUsers: managed.map((x) => ({ ROWID: x.ROWID, name: x.name, email: x.email, company: x.company, status: x.status })),
      shareBreakdown: breakdown, expiringPasswords: expiring,
    },
  });
});

// teams
R('GET', '/api/teams', ({ query }) => {
  const data = [...teams].sort((a, b) => String(b.ROWID).localeCompare(String(a.ROWID))).map(teamRow);
  if (query.include === 'members') {
    const byTeam = {}; data.forEach((t) => { byTeam[str(t.ROWID)] = membersOf(t.ROWID); });
    return ok({ data, members: byTeam });
  }
  return ok({ data });
});
R('POST', '/api/teams', ({ body }) => {
  const row = { ROWID: newId(), name: str(body.name).trim(), description: str(body.description).trim(), created_by: ME, created_time: d(0), is_active: true };
  teams.push(row);
  members.push({ ROWID: newId(), team_id: row.ROWID, user_id: ME, role: 'Admin', permissions: { ...FULL }, joined_time: d(0) });
  return ok({ data: row, notify_to: [] });
});
R('PUT', '/api/teams/:id/toggle-active', ({ params }) => {
  const t = teams.find((x) => same(x.ROWID, params.id)); if (t) t.is_active = isFalse(t.is_active) ? true : !(t.is_active === true || t.is_active === 'true');
  return ok({ data: { ROWID: params.id, is_active: t ? t.is_active : true }, notify_to: [] });
});
R('PUT', '/api/teams/:id', ({ params, body }) => {
  const t = teams.find((x) => same(x.ROWID, params.id)); if (t) { if (body.name) t.name = str(body.name).trim(); if (body.description !== undefined) t.description = str(body.description).trim(); }
  return ok({ data: t || null, notify_to: [] });
});
R('DELETE', '/api/teams/:id', ({ params }) => {
  const i = teams.findIndex((x) => same(x.ROWID, params.id)); if (i >= 0) teams.splice(i, 1);
  for (let k = members.length - 1; k >= 0; k--) if (same(members[k].team_id, params.id)) members.splice(k, 1);
  for (let k = shares.length - 1; k >= 0; k--) if (shares[k].share_type === 'team' && same(shares[k].shared_with, params.id)) shares.splice(k, 1);
  return ok({ notify_to: [] });
});
R('GET', '/api/teams/:id/members', ({ params }) => ok({ data: membersOf(params.id) }));
R('POST', '/api/teams/:id/members', ({ params, body }) => {
  const ids = Array.isArray(body.user_ids) ? body.user_ids : [body.user_id];
  const rows = ids.filter(Boolean).filter((uid) => !members.some((x) => same(x.team_id, params.id) && same(x.user_id, uid)))
    .map((uid) => ({ ROWID: newId(), team_id: str(params.id), user_id: str(uid), role: 'Member', permissions: { ...NONE, ...(body.permissions || {}) }, joined_time: d(0) }));
  rows.forEach((r) => members.push(r));
  return ok({ data: rows, notify_to: [] });
});
R('DELETE', '/api/teams/:teamId/members/:memberId', ({ params }) => { const i = members.findIndex((x) => same(x.ROWID, params.memberId)); if (i >= 0) members.splice(i, 1); return ok({ notify_to: [] }); });
R('PUT', '/api/teams/:teamId/members/:memberId/permissions', ({ params, body }) => {
  const r = members.find((x) => same(x.ROWID, params.memberId));
  if (r) { const p = body.permissions || {}; r.permissions = { edit: p.edit === true, delete: p.delete === true, toggleActive: p.toggleActive === true, addMember: p.addMember === true }; }
  return ok({ data: r || null, notify_to: [] });
});
R('GET', '/api/teams/:id/shared-passwords', ({ params }) => ok({
  data: shares.filter((s) => s.share_type === 'team' && same(s.shared_with, params.id) && shareActive(s)).map((s) => {
    const p = pwById(s.password_id); if (!p) return null;
    const off = isFalse(p.is_active);
    return {
      share_id: s.ROWID, password_id: p.ROWID, folder_id: p.folder_id || '', expiry: s.expiry, permissions: off ? [] : permArr(s.permissions), name: p.name, category: p.category,
      username: p.username, password: off ? null : p.password, url: p.url, notes: off ? null : p.notes, is_active: !off,
      shared_by_name: nameOf(userById(s.created_by)), shared_by_image: null,
    };
  }).filter(Boolean),
}));
R('GET', '/api/teams/:teamId/shared-folders', ({ params }) => ok({
  data: shares.filter((s) => s.share_type === 'folder' && same(s.shared_with, params.teamId) && shareActive(s)).map((s) => {
    const f = folders.find((x) => same(x.ROWID, s.password_id));
    const active = !isFalse(f?.is_active);
    const pws = active ? passwords.filter((p) => same(p.folder_id, s.password_id)).map((p) => ({ ...p, password: isFalse(p.is_active) ? null : p.password, notes: isFalse(p.is_active) ? null : p.notes })) : [];
    return {
      share_id: s.ROWID, folder_id: s.password_id, folder_name: f?.name || 'Shared Folder', expiry: s.expiry, permissions: active ? permArr(s.permissions) : [],
      shared_by: s.created_by, password_count: pws.length, is_active: active, passwords: pws, shared_by_name: nameOf(userById(s.created_by)), shared_by_image: null,
    };
  }),
}));

// chat (served by the main function) + stream function
const teamMsgs = (teamId) => messages.filter((x) => same(x.team_id, teamId))
  .sort((a, b) => (a.created_time < b.created_time ? -1 : a.created_time > b.created_time ? 1 : String(a.ROWID).localeCompare(String(b.ROWID))));
const parseJ = (s) => { try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : null; } catch (e) { return null; } };
R('GET', '/api/teams/:id/messages', ({ params, query }) => {
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 80, 1), 200);
  let rows = teamMsgs(params.id).filter((r) => !(r.message_type === 'evt' && !same(r.sender_id, ME) && parseJ(r.message)?.o === 'delme'));
  let hasMore = false;
  if (query.after_time) rows = rows.filter((r) => r.created_time >= query.after_time).slice(0, limit);
  else {
    if (query.before_time) rows = rows.filter((r) => r.created_time <= query.before_time);
    hasMore = rows.length > limit; rows = rows.slice(-limit);
  }
  const tail = teamMsgs(params.id).filter((r) => same(r.sender_id, ME) && r.message_type !== 'evt').slice(-30).map((r) => ({ ROWID: str(r.ROWID), read_by: r.read_by || '' }));
  return { success: true, data: clone(rows), has_more: hasMore, tail, stream: false };
});
R('POST', '/api/teams/:id/messages/upload', ({ params, body }) => {
  const name = str(body?.get ? body.get('file')?.name : 'attachment.pdf') || 'attachment.pdf';
  const ext2 = name.split('.').pop().toLowerCase();
  const type = ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext2) ? 'image' : ext2 === 'pdf' ? 'pdf' : 'file';
  const row = addMsg(params.id, ME, type, str(body?.get ? body.get('caption') : ''), 0, { cols: { file_id: newId(), file_name: name, file_size: '102400' }, read_by: str(ME) });
  return ok({ data: clone(row) });
});
R('PATCH', '/api/teams/:id/messages/read', () => ok({ marked: 0, event: null }));
R('POST', '/api/teams/:id/polls', ({ params, body }) => {
  const row = addMsg(params.id, ME, 'poll', JSON.stringify({ q: str(body.question).trim(), o: (body.options || []).map(str).filter(Boolean), m: body.multi ? 1 : 0 }), 0, { read_by: str(ME) });
  return ok({ data: clone(row) });
});
R('POST', '/api/teams/:id/messages/:mid/reveal', () => ok({ kind: 'text', text: 'This is a preview of a view-once message.', event: null }));
R('POST', '/api/teams/:id/messages/:mid/events', ({ params, body }) => {
  const op = str(body.op);
  const target = messages.find((x) => same(x.ROWID, params.mid));
  let payload = { o: op, t: str(params.mid) };
  if (op === 'react') payload.e = str(body.e);
  if (op === 'vote') payload.i = body.i || [];
  if (op === 'edit') payload.x = str(body.x);
  if (op === 'del' && target) { target.message = ''; target.message_type = 'deleted'; }
  const row = addMsg(params.id, ME, 'evt', JSON.stringify(payload), 0, { read_by: str(ME) });
  return ok({ data: clone(row) });
});
R('POST', '/api/teams/:id/messages', ({ params, body }) => {
  const text = str(body.message).trim();
  let type = 'text', msg = text;
  if (body.once === true) { type = 'once'; msg = JSON.stringify({ x: text }); }
  else if (body.reply_to || body.thread_id) { type = 'rich'; msg = JSON.stringify({ x: text, ...(body.reply_to ? { r: str(body.reply_to) } : {}), ...(body.thread_id ? { th: str(body.thread_id) } : {}) }); }
  const row = addMsg(params.id, ME, type, msg, 0, { read_by: str(ME) });
  return ok({ data: clone(row) });
});
R('GET', '/api/chat/stream', () => ok({ enabled: false, reason: 'preview' })); // client falls back to focus/send-driven sync
R('POST', '/api/ping/notify', () => ok());
R('POST', '/api/ping', () => ok());

// notifications
const notifFeed = () => {
  const out = notifications.map((r) => {
    const ev = parseJ(r.message) || {};
    return {
      id: `ev:${r.ROWID}`, type: r.type, action: ev.title || ev.details || 'Activity update', details: ev.details, by_name: ev.actor_name, actor_id: ev.actor_id || '',
      ref_name: ev.ref_name || '', scope: ev.scope || 'you', read: r.is_read === true || r.is_read === 'true', created_time: r.created_time, ref_id: ev.ref_id,
    };
  });
  passwords.filter(mine).filter((p) => p.expiry_date).forEach((p) => {
    const t = utcMs(p.expiry_date); const diff = Math.ceil((t - Date.now()) / DAY);
    if (t < Date.now() - 30 * DAY || t >= Date.now() + 7 * DAY) return;
    out.push({
      id: `pwexp:${p.ROWID}:${p.expiry_date.slice(0, 10)}`, type: 'password_expiring',
      action: diff < 0 ? 'Password expired' : diff === 0 ? 'Password expires today' : `Password expiring in ${diff} day${diff > 1 ? 's' : ''}`,
      details: `"${p.name}" ${diff < 0 ? 'expired' : 'expires'} on ${p.expiry_date.slice(0, 10)}`, created_time: p.expiry_date, ref_id: p.ROWID, urgent: diff <= 1,
    });
  });
  shares.filter((s) => s.expiry && utcMs(s.expiry) > Date.now() && utcMs(s.expiry) < Date.now() + 3 * DAY && (same(s.created_by, ME) || str(s.shared_with).toLowerCase() === MY_EMAIL().toLowerCase())).forEach((s) => {
    const hours = Math.max(1, Math.round((utcMs(s.expiry) - Date.now()) / 3_600_000));
    const left = hours >= 24 ? `${Math.round(hours / 24)} day${Math.round(hours / 24) > 1 ? 's' : ''}` : `${hours} hour${hours > 1 ? 's' : ''}`;
    out.push({
      id: `shexp:${s.ROWID}`, type: 'share_expiring', action: same(s.created_by, ME) ? 'A share you created is expiring' : 'Shared access is expiring',
      details: `Access to "${shareItemName(s) || 'an item'}" ends in ${left}`, created_time: d(0), ref_id: s.password_id, urgent: hours <= 24,
    });
  });
  return out.sort((a, b) => utcMs(b.created_time) - utcMs(a.created_time));
};
R('GET', '/api/notifications', ({ query }) => {
  if (query.scope === 'org') {
    return ok({ data: [...logs].sort((a, b) => utcMs(b.created_time) - utcMs(a.created_time)).slice(0, 80).map((l) => ({ id: `audit:${l.ROWID}`, type: 'audit', action: l.action || 'Activity', details: l.details || '', by_name: l.user_email || '', created_time: l.created_time })) });
  }
  return ok({ data: notifFeed() });
});
const noteIds = (body) => (body.all === true ? notifications.map((n) => str(n.ROWID)) : (Array.isArray(body.ids) ? body.ids : []).map((x) => (/^ev:(\d+)$/.exec(str(x)) || [])[1]).filter(Boolean));
R('POST', '/api/notifications/mark-read', ({ body }) => { const ids = noteIds(body); notifications.forEach((n) => { if (ids.includes(str(n.ROWID))) n.is_read = true; }); return ok({ updated: ids.length }); });
R('DELETE', '/api/notifications', ({ body }) => {
  const ids = noteIds(body); let removed = 0;
  for (let i = notifications.length - 1; i >= 0; i--) if (ids.includes(str(notifications[i].ROWID))) { notifications.splice(i, 1); removed++; }
  return ok({ removed });
});

// activity logs
const logScope = (scope) => (scope === 'org' ? logs : logs.filter((l) => l.user_email === MY_EMAIL()));
R('POST', '/api/activity-logs/bulk-delete', ({ body }) => {
  const ids = (body.ids || []).map(str);
  for (let i = logs.length - 1; i >= 0; i--) if (ids.includes(str(logs[i].ROWID))) logs.splice(i, 1);
  return ok({ deleted: ids.length });
});
R('GET', '/api/activity-logs/analytics', () => {
  const rows = [...logs]; const byUser = {}; const byAction = {};
  rows.forEach((l) => { const u = l.user_email || 'External'; byUser[u] = (byUser[u] || 0) + 1; const a = (l.action || 'Unknown').toLowerCase(); byAction[a] = (byAction[a] || 0) + 1; });
  return ok({
    totalLogs: rows.length,
    byUser: Object.entries(byUser).map(([email, count]) => ({ email, count })).sort((a, b) => b.count - a.count),
    byAction: Object.entries(byAction).map(([action, count]) => ({ action, count })).sort((a, b) => b.count - a.count),
    events: rows.filter((l) => l.created_time).map((l) => ({ t: String(l.created_time), a: str(l.action).toLowerCase() })),
    isAdmin: true, currentUserEmail: MY_EMAIL(),
  });
});
R('GET', '/api/activity-logs', ({ query }) => {
  let rows = [...logScope(query.scope)].sort((a, b) => utcMs(b.created_time) - utcMs(a.created_time) || String(b.ROWID).localeCompare(String(a.ROWID)));
  if (query.page === undefined) return ok({ data: clone(rows.slice(0, 200)), currentUserEmail: MY_EMAIL(), isAdmin: true });
  const q = str(query.search).trim().toLowerCase();
  if (q) rows = rows.filter((l) => [l.action, l.user_email, l.details].some((v) => str(v).toLowerCase().includes(q)));
  const a = str(query.action).trim().toLowerCase();
  if (a && a !== 'all') rows = rows.filter((l) => str(l.action).toLowerCase().includes(a));
  if (query.from) rows = rows.filter((l) => l.created_time >= query.from);
  if (query.to) rows = rows.filter((l) => l.created_time <= query.to);
  const pageSize = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 15));
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  return ok({ data: clone(rows.slice((page - 1) * pageSize, page * pageSize)), total: rows.length, page, pageSize, currentUserEmail: MY_EMAIL(), isAdmin: true });
});

// external users (extras function; consumed via fetch())
const extView = (u) => {
  const mail = u.email.toLowerCase();
  const its = shares.filter((s) => /^external/.test(s.share_type) && str(s.shared_with).toLowerCase() === mail);
  return { ...u, share_count: its.length, can_edit: true, shared_by: [...new Set(its.map((s) => str(s.created_by)))].map((id) => ({ user_id: id, name: nameOf(userById(id)) })) };
};
R('GET', '/api/external-users', ({ query }) => {
  const orgView = query.view === 'org';
  const list = extUsers.filter((u) => orgView || same(u.created_by, ME) || shares.some((s) => same(s.created_by, ME) && /^external/.test(s.share_type) && str(s.shared_with).toLowerCase() === u.email.toLowerCase()));
  return ok({ data: list.map(extView), is_admin: true });
});
R('POST', '/api/external-users/manual', ({ body }) => {
  const email = str(body.email).trim().toLowerCase();
  const row = { ROWID: newId(), name: body.name || '', email, domain: domainOf(email), company: body.company || '', status: 'active', notes: body.notes || '', first_shared_time: d(0), last_shared_time: d(0), created_by: ME, CREATORID: ME, is_favorite: false };
  if (email && !extUsers.some((u) => u.email.toLowerCase() === email)) extUsers.push(row);
  return ok({ data: row });
});
R('PUT', '/api/external-users/:id/favorite', ({ params, body }) => { const u = extUsers.find((x) => same(x.ROWID, params.id)); if (u) u.is_favorite = !!body.is_favorite; return ok({ data: u || null }); });
R('GET', '/api/external-users/:id/analytics', ({ params }) => {
  const u = extUsers.find((x) => same(x.ROWID, params.id));
  const its = u ? shares.filter((s) => /^external/.test(s.share_type) && str(s.shared_with).toLowerCase() === u.email.toLowerCase()) : [];
  const active = its.filter(shareActive).length;
  return ok({
    analytics: {
      total: its.length, active, expired: its.length - active,
      passwordShares: its.filter((s) => s.share_type === 'external').length, folderShares: its.filter((s) => s.share_type === 'external_folder').length,
      timeline: its.map((s) => ({
        ROWID: s.ROWID, type: s.share_type === 'external_folder' ? 'folder' : 'password', item_name: shareItemName(s) || (s.share_type === 'external_folder' ? 'Folder' : 'Password'),
        expiry: s.expiry, is_expired: !!s.expiry && utcMs(s.expiry) < Date.now(), permissions: permArr(s.permissions), created_time: s.created_time, shared_by: nameOf(userById(s.created_by)),
      })),
    },
  });
});
R('PUT', '/api/external-users/:id', ({ params, body }) => {
  const u = extUsers.find((x) => same(x.ROWID, params.id));
  if (u) ['name', 'company', 'status', 'notes'].forEach((k) => { if (body[k] !== undefined) u[k] = body[k]; });
  return ok({ data: u || null });
});
R('DELETE', '/api/external-users/:id', ({ params }) => { const i = extUsers.findIndex((x) => same(x.ROWID, params.id)); if (i >= 0) extUsers.splice(i, 1); return ok(); });

// global search
R('GET', '/api/search', ({ query }) => {
  const q = str(query.q).trim().toLowerCase();
  if (q.length < 2) return ok({ data: { passwords: [], folders: [], teams: [], users: [], externalUsers: [] } });
  const has = (v) => str(v).toLowerCase().includes(q);
  return ok({
    data: {
      passwords: passwords.filter(mine).filter((p) => has(p.name)).slice(0, 5).map((p) => ({ ROWID: p.ROWID, name: p.name, username: p.username, category: p.category, folder_id: p.folder_id })),
      folders: folders.filter((f) => same(f.owner_id, ME) && has(f.name)).slice(0, 5).map((f) => ({ ROWID: f.ROWID, name: f.name })),
      teams: teams.filter((t) => has(t.name) || has(t.description)).slice(0, 5).map((t) => ({ ROWID: t.ROWID, name: t.name, description: t.description })),
      users: users.filter((u) => has(nameOf(u)) || has(u.email_id)).slice(0, 5).map((u) => ({ ROWID: u.user_id, name: nameOf(u), email: u.email_id })),
      externalUsers: extUsers.filter((u) => has(u.email) || has(u.name) || has(u.company)).slice(0, 5).map((u) => ({ ROWID: u.ROWID, name: u.name, email: u.email, company: u.company })),
    },
  });
});
R('POST', '/api/cron/check-expiry', () => ok({ message: 'ok' }));

// ───────────────────────────── dispatcher ─────────────────────────────
const parseQuery = (qs) => {
  const out = {};
  new URLSearchParams(qs || '').forEach((v, k) => { out[k] = v; });
  return out;
};
const parseBody = (data) => {
  if (data === undefined || data === null || data === '') return {};
  if (typeof data === 'string') { try { return JSON.parse(data); } catch (e) { return {}; } }
  if (typeof FormData !== 'undefined' && data instanceof FormData) return data; // uploads
  return typeof data === 'object' ? data : {};
};

// Returns the JSON body for a request. Never throws.
function handle({ method, url, baseURL, params, data }) {
  try {
    let full = str(url);
    if (baseURL && !/^https?:\/\//i.test(full)) full = `${str(baseURL).replace(/\/$/, '')}/${full.replace(/^\//, '')}`;
    const q = full.indexOf('?');
    const rawQuery = q >= 0 ? full.slice(q + 1) : '';
    let path = (q >= 0 ? full.slice(0, q) : full).split('#')[0].replace(/^https?:\/\/[^/]+/i, '');
    path = path.replace(/^\/(?:app\/)?server\/[^/]+/, '');
    const query = { ...parseQuery(rawQuery), ...(params && typeof params === 'object' ? Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== null)) : {}) };
    const verb = str(method || 'GET').toUpperCase();
    const body = parseBody(data);
    for (const r of routes) {
      if (r.method !== verb) continue;
      const mt = r.re.exec(path);
      if (!mt) continue;
      const p = {}; r.keys.forEach((k, i) => { p[k] = decodeURIComponent(mt[i + 1]); });
      return clone(r.fn({ params: p, query, body, path }));
    }
    if (verb === 'GET') { console.warn('[previewMock] unmatched GET', url); return { success: true, data: [] }; }
    return { success: true, message: 'ok' };
  } catch (e) {
    console.warn('[previewMock] handler error', e && e.message, url);
    return str(method || 'GET').toUpperCase() === 'GET' ? { success: true, data: [] } : { success: true, message: 'ok' };
  }
}

export default function installPreviewMock(axios) {
  if (!axios || axios.__previewMockInstalled) return;
  axios.__previewMockInstalled = true;

  // Preview helper: localStorage.setItem('ks-preview-latency', '3000') slows every response down
  // (in ms) so loading states and skeletons can be reviewed. Remove the key to go back to instant.
  const latency = () => {
    try { return Math.min(30000, Math.max(0, Number(localStorage.getItem('ks-preview-latency')) || 0)); } catch { return 0; }
  };
  const later = (fn) => { const ms = latency(); return ms ? new Promise((r) => setTimeout(() => r(fn()), ms)) : Promise.resolve(fn()); };

  axios.defaults.adapter = (config) => later(() => ({
    data: handle({ method: config.method, url: config.url, baseURL: config.baseURL, params: config.params, data: config.data }),
    status: 200, statusText: 'OK', headers: {}, config, request: {},
  }));

  // AuthContext, GlobalSearch and ExternalUsers use fetch() directly.
  if (typeof window !== 'undefined' && typeof window.fetch === 'function' && !window.__previewFetchInstalled) {
    window.__previewFetchInstalled = true;
    const realFetch = window.fetch.bind(window);
    window.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      if (!/\/server\//.test(url)) return realFetch(input, init);
      const method = init.method || (input && input.method) || 'GET';
      // Preview helper: run localStorage.setItem('ks-preview-signedout','1') and reload to review the sign-in page.
      if (/\/api\/userinfo/.test(url)) {
        let out = false;
        try { out = localStorage.getItem('ks-preview-signedout') === '1'; } catch { /* ignore */ }
        if (out) return Promise.resolve(new Response('{}', { status: 401, headers: { 'Content-Type': 'application/json' } }));
      }
      const respond = () => new Response(JSON.stringify(handle({ method, url, data: init.body })), { status: 200, headers: { 'Content-Type': 'application/json' } });
      // Sign-in stays instant so the app opens; everything else honours the latency setting.
      return /\/api\/userinfo/.test(url) ? Promise.resolve(respond()) : later(respond);
    };
  }

  console.info('[previewMock] installed: serving dummy data, no backend');
}
