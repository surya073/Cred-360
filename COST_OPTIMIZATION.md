# CRED 360 – Request & Cost Optimization

Catalyst bills (and rate-limits) per **function invocation**, **Data Store operation** (ZCQL reads, inserts/updates),
**File Store** and **Data Streams** traffic. The cheapest request is the one never sent, so the rules below are
ordered by how much they save.

## 1. What a page costs today (measured on the Development app)

| Screen | XHR requests on first load |
|---|---|
| Dashboard | 6 (`profile/info`, `userinfo`, `notifications`, `chat/stream`, `dashboard`, `passwords/expiring`) |
| Passwords | 6 (same shell calls + `folders-with-passwords`, `categories`) |
| Group chat (open) | shell calls + 1 message page; afterwards **0 background polling** |

Shell calls (`profile/info`, `userinfo`, `notifications`, `chat/stream`) happen once per page load, not per route.
Browser `304` answers (ETag) mean the Data Store is not re-read for unchanged data.

## 2. Rules already in place

0. **Dashboard** responses are cached server-side for 20 s per session (cleared on any write).

1. **Single API wrapper** (`src/services/api.js`): identical concurrent GETs share one request; GET responses are cached
   in memory (30 s default, **5 min** for categories, roles, userinfo and profile info); any write clears the cache.
2. **Chat is socket-first**: Data Streams carries content-free pings only; clients sync only on a ping, on send, on tab
   focus when the socket is down, or on manual refresh. No interval polling anywhere.
3. **Chat writes are batched or skipped**
   - "Mark read" is requested only when a message from someone else is genuinely unread by me
     (`hasOthersContent` checks `read_by`), so re-syncing already-read messages costs nothing.
   - One `seen` event row is written per read batch (not per message); it carries the read time.
   - Chat writes never clear the unrelated GET cache (`KEEP_CACHE`).
4. **Presence is cheap**: a heartbeat only while the chat is open, visible and the socket is live – every **90 s**
   (online for 200 s after the last beat), with a throttled reply so a newcomer sees who is online without a loop.
   Presence is never stored; it is a ping.
5. **Membership checks are cached** (30 s in `chat.js`, 60 s in the stream function), so most pings skip the
   `TeamMembers` ZCQL query.
6. **Fonts**: one Google Fonts request, only the 8 theme fonts and 4 weights (was ~25 families / 2 requests); the unused
   Tabler icon font CDN request was removed.
7. **Tabs/theme/fonts cost no requests**: theme, palette and font are CSS variables + `localStorage`; the sliding tab
   thumb is pure CSS driven by measured sizes.
8. Route-level code splitting (`React.lazy`) keeps the first JS download small.

## 3. Data Store quota notes

- Every chat *action* (react, pin, vote, edit, seen, delete) is an **INSERT** into `TeamMessages` (quota ≈ 5000/month).
  Prefer the cheaper path when adding features: edit = 1 insert, seen = 1 insert per read batch.
- `read_by` is updated with **one bulk `updateRows`** per mark-read call, never one update per message.
- Always select only the columns you need (`SELECT ROWID, name …`) and page large reads (`selectAll` helper).
  `SELECT *` appears ~48 times in the functions – the largest remaining read cost.

## 4. Recommended next steps (not done yet, by expected saving)

1. ~~Cache `/api/dashboard` server-side~~ **Done** (20 s per session, cleared by any write on that instance). The
   remaining cost is that it still reads and decrypts all of a user's passwords on a cache miss; compute strength at
   write time and store it to remove the decrypt.
2. **Merge `userinfo` + `profile/info`** into one call – both run `getCurrentUser` on every page load.
3. **Cache `getCurrentUser()` per instance** (token → user, 30–60 s). It is called at the top of every route.
4. **Replace `SELECT *` with column lists** on list endpoints (passwords, folders, shares) and move the decrypt of
   secrets to the single-password "reveal" request rather than the list.
5. **Cache the stream token** (`chat/stream`) in `sessionStorage` until close to expiry to avoid a function call per
   page load.
6. Keep `TeamMessages` lean: archive or purge old `evt` rows (reactions/seen/edit) once folded, or add a
   `last_seen` column when schema changes become possible, to turn "seen" inserts into updates.
7. Production: set function memory/timeouts to the smallest values that pass; the people/extras functions are rarely hot.

## 5. Checklist before adding a feature

- [ ] Can it be derived from data already loaded? (no new request)
- [ ] Is it a read that can be cached/deduped through `services/api.js`?
- [ ] Does it need a socket ping, or can the next normal sync pick it up?
- [ ] Does the write invalidate only what it changes (`KEEP_CACHE` for chat-like traffic)?
- [ ] Are ZCQL columns and `LIMIT` explicit?
