# CRED-360 (KeyShare)

Credential/password manager with sharing, built on **Zoho Catalyst** (serverless). Branded "keyShare" in the UI.
Users store encrypted passwords in folders/categories, and share them with users, teams, or external people (token + passphrase links). Roles: Admin, Team Lead, Employee, Intern.

- Catalyst project: `CRED-360` (id `46135000000013072`), org `60073973215`, environment **Development** only, timezone Asia/Kolkata (see `.catalystrc`, `catalyst.json`).
- Hosted at `https://cred-360-60073973215.development.catalystserverless.in/app/`.

## Layout

```
catalyst.json                 Catalyst CLI config: 3 function targets + React client (zcatalyst-cli-plugin-react)
cred-360-client/              React 19 + CRA (react-scripts 5), HashRouter, axios, recharts
  src/pages/                  Dashboard, Passwords, Folders, Categories, Teams, Users, ExternalUsers,
                              ShareManager, ActivityLogs, Settings, PublicShare, Login
  src/components/             Navbar, Sidebar, ShareModal, FolderShareModal, NotificationPanel, TeamChat, GlobalSearch, ...
  src/context/                Auth, Profile, ShareNotif, Navbar, Theme providers
  src/services/api.js         axios wrapper: in-flight dedupe + 30s GET cache, cleared on any write
  src/utils/encryption.js     client-side crypto-js helpers
  src/styles/                 plain CSS per area (theme.css holds tokens; polish.css is the latest overrides)
  src/fullBackend             scratch/reference copy of backend code, not used at runtime
functions/
  cred_360_function/          Advanced I/O (Express): auth, profile, dashboard, categories, passwords,
                              folders, shares (user/team/folder/external), public share verification
  cred_360_people_function/   Advanced I/O (Express): users/roles/invites, teams + members, notifications, activity logs
  cred_360_extras_function/   Advanced I/O (Express): external users, global search, user analytics, cron expiry check
  shared-utils/               constants, encryption, helpers, permissions used by all three functions
```

All functions: Node 18, Express, `zcatalyst-sdk-node`, entry `index.js`. Routes are all under `/api/...`.

## Request routing

The client calls each function at `/server/<function_name>/api/...`. The split matters when adding endpoints:
- `/server/cred_360_function` — passwords, folders, categories, shares, profile, dashboard, auth
- `/server/cred_360_people_function` — users, teams, notifications, activity-logs
- `/server/cred_360_extras_function` — external-users, search, users/:id/analytics, cron

Components hardcode these base paths in a per-file `const API = ...` (no central config).

## Data (Catalyst Data Store, queried with ZCQL)

Tables used: `Passwords`, `PasswordHistory`, `PasswordTotp`, `CredentialSets`, `CredentialSetShares`, `PasswordShares`, `Folders`, `Teams`, `TeamMembers`, `Users`, `ExternalUsers`, `Categories`, `ActivityLogs`, `TeamMessages`, `Notification`, `PasswordFavorites`, `AccessRequests` (NOT `NotificationEvents` - that table does not exist; it silently broke every notification until fixed).
- `PasswordFavorites` (`user_id`, `password_id`, `created_time`): one row per starred password per user, read/written only through `app.__admin` and always filtered to the signed-in user (`/api/passwords/favorites`, `PUT /api/passwords/:id/favorite`).
- `POST /api/passwords/breach-check` checks the caller's own passwords against Have I Been Pwned's range API (only 5-char SHA-1 prefixes leave the server; nothing is stored). The add/edit form checks the typed password from the browser the same way (`utils/breach.js`).
- **Vault health** (`cred_360_function/health.js`, page `pages/VaultHealth.jsx` at `/health`): `computeHealth(rows)` scores the caller's OWN passwords (each starts at 100, minus points for weak/moderate, reused, breached, old >365d, expired, unencrypted legacy plaintext; vault = average, empty vault = 100). The dashboard `healthData`/recommendations use the same function. `GET /api/passwords/health` returns ids, issues and reuse group numbers only (never secrets or hashes); `POST /api/passwords/health/encrypt-legacy` re-encrypts the caller's plaintext rows. Passwords columns `password_changed_time` (set on create and when the secret changes), `breach_count` and `breach_checked_time` (written by breach-check, reset when the secret changes). Tests: `functions/tests/health.test.js tests/passwordHistory.test.js tests/totp.test.js tests/credentialSets.test.js`.
- **Password history** (`cred_360_function/passwordHistory.js`, UI `components/PasswordHistory.jsx` in the edit form): `PasswordHistory` table (`password_id`, `password` encrypted, `changed_by`, `changed_time`, `source` edit|restore). `PUT /api/passwords/:id` saves the old secret (via `recordHistory`, before the update) only when the secret really changes; the last 10 are kept. List, `/:historyId/reveal` (audited) and `/:historyId/restore` need `userCanOnPassword(..,'edit')` and answer 404 otherwise; all table access is admin-scoped and filtered by `password_id`. `purgeShares` also purges history, so every delete path cleans it. Tests: `functions/tests/passwordHistory.test.js tests/totp.test.js tests/credentialSets.test.js`.
- **2FA codes / TOTP** (`cred_360_function/totp.js`, UI `components/TotpCode.jsx` chip + `components/TotpSetup.jsx` in the edit form, `utils/totp.js`): keys live in their own `PasswordTotp` table (`password_id`, `owner_id`, `secret` = encrypted JSON {secret, algorithm, digits, period, issuer}), NEVER as a Passwords column, because many routes (lists, folder views, the public external share) read whole Passwords rows. Admin-scoped, keyed by `password_id`. `PUT/DELETE /api/passwords/:id/totp` owner only (accepts a base32 key or `otpauth://totp/...`); `POST /api/passwords/:id/totp/code` needs view access, returns only the current code (non-owners audited at most once per 10 min). Lists carry `has_totp` via `totpIdSet`. `purgeShares` also purges keys. QR screenshots are decoded in the browser (`jsqr`). Tests: `functions/tests/totp.test.js tests/credentialSets.test.js` (includes RFC 6238 vectors).
- **Credential sets** (`cred_360_function/credentialSets.js`, page `pages/CredentialSets.jsx` at `/credentials`): one item made of ordered typed fields (`label` section heading, `text`, `secret`, `url`, `note`), built with a drag-and-drop editor and starter templates. `CredentialSets` (`fields` = the WHOLE field list as one encrypted JSON, max 40 fields / 10,000 stored chars; `field_count`, `secret_count`) and `CredentialSetShares` (`set_id`, `share_type` user|team, `shared_with`, `permissions` 'view'|'view,edit', `expiry`, `created_by`, `is_viewed` 'true'|'false'). Both admin-scoped and always filtered by owner/set/recipient. Reads mask secrets (`value: null, has_value`); `POST /:id/fields/:fieldKey/reveal` releases one (audited for sharees). A secret sent back as null keeps its stored value. Owner-only: share, revoke, delete; 'edit' sharees may change fields (owner is notified). Share Manager lists them via `GET /api/credential-sets/shares/mine` (rows keyed `_key` because ROWIDs come from two tables). Tests: `functions/tests/credentialSets.test.js`.
- **Activity log categories**: `LOG_CATEGORIES` in `cred_360_people_function/index.js` (server filter, `?action=<key>`) and `client utils/activityCategories.js` (icons, colours, labels) must list the same phrases. **ZCQL's LIKE wildcard is `*`, not `%`** (and LIKE ignores case); `%` silently matches nothing.
- **Temporary access** (`cred_360_function/accessRequests.js`, page `pages/AccessRequests.jsx` at `/access`): a user asks a password's owner for access for 1h-7d; approval creates an ordinary user share with an `expiry`, so existing access checks end it. `AccessRequests` rows (requester_id, approver_id, password_id, item_name, reason, duration_hours, permissions, status pending|approved|denied|cancelled|ended, share_id, access_until, ...) are read/written only through the admin scope and always filtered to the caller. A requester may name a password only if a user share for their e-mail exists (expired is fine); otherwise they pick a person and describe it, and the approver picks one of their own passwords. Approval never downgrades a permanent share and never grants delete. Tests: `functions/tests/accessRequests.test.js`.
- Folder shares live in `PasswordShares` with `share_type = 'folder'`, and the folder id is stored in the `password_id` column.
- Share `permissions` is a comma-separated string (`view,edit,delete`); `expiry` is a UTC `YYYY-MM-DD HH:mm:ss` string.
- ZCQL results are wrapped by table name (`row.Passwords || row`); code consistently unwraps this way.
- Booleans may come back as strings (`'false'`); existing code checks both `=== false` and `=== 'false'`.

## Auth, roles, permissions

- Catalyst user management handles login; the client calls `/api/userinfo` (401 means show `Login`) and logs out via `window.catalyst.auth.signOut`.
- Catalyst roles map to app roles via `ROLE_MAP` in `shared-utils/constants.js` (App Administrator→Admin, App User→Employee, TeamLead→Team Lead, Intern→Intern). Role/profile-folder ids in that file are environment-specific.
- Access to shared items goes through `userCanOnPassword` / `userCanOnFolder` in `shared-utils/permissions.js` (owner, direct share, team share, folder share including descendant folders). Reuse these instead of reimplementing checks. They walk UP from the item's folder (`getFolderChain`) and look for a share on any ancestor, so the cost is about 2 + depth queries whatever the number of shares; the shared root folder must be active (for passwords and folders alike); any lookup error denies.
- External shares: token + passphrase, with rate limiting (`checkRateLimit`, `recordFailedAttempt`, `clearAttempts`).
- Secrets are encrypted server-side with AES-256-GCM (`shared-utils/encryption.js`, format `iv:authTag:ciphertext` hex). `decrypt` returns non-matching legacy plaintext unchanged. Requires `ENCRYPTION_KEY` (64 hex chars) env var, set in the `catalyst-config.json` of the core, people and extras functions (the same key in all three; never change it, or existing ciphertext becomes unreadable).
- Activity logging is fire-and-forget via `logActivity`. Notifications go through `notify()` / `pushNotification` in `shared-utils/helpers.js`: ONE row PER RECIPIENT in `Notification` (`user_id`, `type`, `message` JSON, `is_read`, `created_time`), teams expanded to members, actor never notified. Routes return the notified ids as `notify_to`; `services/api.js` relays them as a content-free socket ping.
- **Roles & permissions** live in `shared-utils/roles.js` (one matrix, served by `GET /api/roles`, enforced with `can(user, key)`). Team-level rights (edit/delete/toggleActive/addMember) stay per membership on `TeamMembers.permissions`.
- Every function wraps `catalyst.initialize(req)` as `initApp(req)`, which adds a lazy admin-scoped `app.__admin`. System writes (notifications, audit log) and File Store use it because ordinary roles have no insert/File Store permission.

## Security model (keep these invariants)

- **No plaintext secrets in list responses.** Password lists return `password: null` plus `has_password` and `strength`. The secret is released one at a time by `POST /api/passwords/:id/reveal` (checked with `userCanOnPassword(..,'view')`; non-owner access is audited). The client uses `components/SecretField.jsx` and `utils/secrets.js` and never caches secrets. CSV export goes through `POST /api/passwords/export` (owner-only, audited, rate-limited). Edit forms send an empty password to keep the current one.
- **`shared-utils/security.js` `applySecurity(app)`** runs first in every function: every `:id`, `:teamId`, `:memberId`, `:mid`, `:fileId`... must be digits and `:token` must be 64 hex chars, plus security headers and `Cache-Control: no-store`. Name new route params accordingly. Chat routes use `:conv` (team id or `dm-<low>-<high>`) and validate it themselves.
- **External shares**: owner only (Admins included, since they cannot reveal others' secrets either). The recipient e-mail must be valid and the link always expires (default 7 days, max 30). The passphrase is stored as an scrypt hash (`s1:` prefix, `hashPassphrase`/`verifyPassphrase`, both async so the public route never blocks the event loop), and legacy plaintext rows still verify. The e-mail carries the link only; the passphrase is returned once to the sharer (`ExternalShareResult.jsx`). Re-sharing the same item with the same e-mail replaces the token. Inactive items are never released.
- **Chat visibility**: team members see messages with `created_time >= TeamMembers.joined_time` (enforced in every chat query, `teamAccess()` in `chat.js`). Re-adding a member creates a new boundary. Direct messages are stored in `TeamMessages` with `team_id = dm-<low>-<high>` and are readable only by those two users (no admin oversight). `GET /api/chat/conversations` powers Quick Chat (`pages/QuickChat.jsx`). A message page (`GET .../messages`, no `after_time`) holds `limit` real messages; their `evt` rows (reactions, edits, seen markers) come from a second query covering the same time window, so events never take a message's place. View-once reveal fails closed and resolves races by keeping only the earliest `viewed` row.
- **Team-scoped reads** (`/api/teams/:id/members|shared-passwords|shared-folders`) need membership or `teams.manage_all`.
- **Bug reports**: `cred_360_function/bugReports.js` + `BugReports` table (see `BUG_REPORTS_SETUP.md`); screenshots are checked by their magic bytes and streamed after an owner/admin check.
- **Backend tests**: `cd functions && node --test --test-force-exit tests/security.test.js tests/accessRequests.test.js tests/health.test.js tests/passwordHistory.test.js tests/totp.test.js tests/credentialSets.test.js` (list the files; `tests/` as a directory does not work here). They run the real Express apps against a fake Catalyst SDK (`tests/harness.js`). Add a test with every new sensitive route.

## Query volume (every Data Store call is metered)

- ZCQL returns at most 300 rows per query. Use `selectAll` (helpers.js) for any list that can grow, and batch `IN (...)` lists to 200 ids.
- Never load a whole table to filter in JS: put the user/team scope in the WHERE.
- `notify()` batches: one team expansion query and one bulk insert per event. Use `insertRows` / `updateRows` / `deleteRows` in chunks of 200 instead of per-row writes in loops.
- Don't cache authorisation data for more than ~10-15 s, and never cache a failed lookup.
- Client: background timers are deliberately slow (socket self-test 5 min, presence beat 3 min, polling only while the socket is down). `services/api.js` `TARGETED` lists writes that only clear the cached GETs they affect.

## Gotchas

1. **`shared-utils` is copied, not linked.** Functions do `require('shared-utils/...')`, resolved from a copy inside each function's `node_modules/shared-utils/` (gitignored). The root `functions/shared-utils/` is the source of truth, but the copies have drifted (`permissions.js` differs in all three; `helpers.js` in extras). After editing `functions/shared-utils/*`, sync it into all three `node_modules/shared-utils/` folders before serve/deploy. A fresh clone has no copies at all, so they must be created.
2. **Secrets in the repo.** `cred_360_function/catalyst-config.json` contains the real `ENCRYPTION_KEY` and is tracked in git. Don't print it or copy it elsewhere. Prefer moving it out of version control.
3. **SQL built by string interpolation.** ZCQL queries are assembled with template strings (`WHERE x = '${val}'`). Escape or validate any user-supplied value (see `escapeLike` in helpers) when adding queries.
4. Hardcoded environment ids (role ids, `PROFILE_FOLDER_ID`, `APP_URL`) in `shared-utils/constants.js` and at the top of `cred_360_function/index.js` (duplicated there) are Development values. Production will need different ones.
5. `GET` responses on the client are cached for 30s. Pass `{ fresh: true }` for data that must be current, and add new volatile endpoints to `NO_CACHE` in `api.js`.
6. Catalyst rejects `+` in email IDs (plus-addressing). The invite role-id map gives Employee and Intern the same id, so invite re-applies the chosen role after registering.
7. Realtime: one shared Data Streams socket per browser (`services/realtime.js`: Web Locks + BroadcastChannel). The client library reconnects by itself (first attempt often closes 1006 with `key_mismatch`), so close/error must not tear the socket down. A socket can also report "open" yet silently deliver nothing, with no close/error to show it, so the leader tab pings itself (`/api/ping/notify` to its own id) after open, on returning to the tab and every 5 min, expects the echo within 9s, and rebuilds the socket with a fresh token if it never arrives (backs off after 3 failures).
8. `cred-360-client/build/`, `node_modules/`, `.build/` and `.env*` are gitignored.

## Commands

Run from the repo root unless noted. Catalyst CLI must be logged in (`catalyst login`).

```bash
# Local dev (Catalyst serves functions + client together; Data Store calls hit Development data)
catalyst serve

# Client only
cd cred-360-client && npm install && npm start      # CRA dev server on :3000
cd cred-360-client && npm run build
cd cred-360-client && npm test                      # Jest + Testing Library (only App.test.js exists)

# Install function deps
cd functions/<function_name> && npm install

# Deploy to Development
catalyst deploy                       # everything
catalyst deploy --only functions      # backend only
catalyst deploy --only client         # frontend only
```

Serve locally and test before deploying. Promote to Production only after Development is verified.

## Conventions

- Backend: `'use strict'`, CommonJS, one big Express `index.js` per function, handlers wrapped in try/catch returning JSON `{ message }` / data with proper HTTP status. Common helpers (`getCurrentUser`, `now`, `logActivity`, `mapBy`, `escapeLike`) come from `shared-utils/helpers`.
- Frontend: function components with hooks, `.jsx` for components/pages, axios via `services/api.js` (not raw axios) so caching and invalidation work, global state via context providers in `src/context`, plain CSS files imported in `App.js`.
- There is no linter/formatter config beyond CRA's `react-app` ESLint preset. Backend tests live in `functions/tests/` (node:test, no dependencies).
- Don't commit unless asked. The working tree currently has many uncommitted client changes plus untracked `Login.jsx` and `polish.css`.
