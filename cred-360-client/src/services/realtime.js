// One shared Data Streams socket for the whole app (team chat, notifications, ...).
//
// The channel only ever carries content-free pings ({ t, team_id | to, uid }); anything the
// user may read is fetched afterwards through the authenticated REST API. Consumers subscribe
// with subscribe(handler); nothing here polls.
//
// One connection per BROWSER, not per tab: every tab asks for a lock (Web Locks API); the tab that
// holds it owns the socket and relays pings to the other tabs over a BroadcastChannel. A stream
// token identifies the user, so several tabs each opening their own socket would displace one
// another. If the lock holder closes, the lock passes to another tab automatically.
//
// Plain axios on purpose (not services/api): token requests must never be cached.
import axios from 'axios';

const STREAM_API = '/server/cred_360_stream_function';
const LOCK_NAME = 'keyshare-realtime';
const RETRY_MIN_MS = 15000;
const RETRY_MAX_MS = 5 * 60 * 1000;
const DOWN_REBUILD_MS = 45000; // stay-down time after which a brand-new socket is built

// A socket can report "open" yet never deliver anything (seen after a page load, and on long-lived tabs):
// no close/error fires, so nothing in the library tells us. To catch it, the leader tab pings ITSELF
// and expects the echo (the channel broadcasts to every subscriber, including the sender). No echo
// means the socket is dead: build a fresh one (new token), exactly what a page reload would do.
const SELFTEST_DELAY_MS = 2500;          // after "open": let the subscription settle first
const SELFTEST_WAIT_MS = 12000;          // how long to wait for ANY event (the echo can queue behind others)
const SELFTEST_EVERY_MS = 5 * 60 * 1000; // re-check while the tab is visible and the stream has been quiet (each test is one API call)
const SELFTEST_MIN_GAP_MS = 3 * 60 * 1000; // never test more often than this (also bounds the API cost)
const SELFTEST_SKIP_IF_EVENT_MS = 45 * 1000; // an event this recent already proves the socket works: no need to test
const REBUILD_BACKOFF_AFTER = 3;         // consecutive failed self-tests before we back off hard

let socket = null;
let live = false;
let myId = null;
let starting = false;
let retryTimer = null;
let retryMs = RETRY_MIN_MS;
let watchdog = null;
let wanted = false;       // connect() was called and disconnect() hasn't been
let isLeader = false;     // this tab owns the socket
let releaseLock = null;
let testDelay = null;     // timer: start the self-test
let testWait = null;      // timer: the echo didn't arrive
let testPending = false;  // a self-test ping is out and its echo hasn't arrived yet
let lastTestAt = 0;
let testPeriodic = null;
let failedTests = 0;      // consecutive self-tests that got no echo
let lastEventAt = Date.now(); // last time ANY stream event reached this browser (leader or relayed to a follower)

// How long since the stream last delivered anything. A deaf socket delivers nothing at all, so a long
// silence is the signal to verify the connection.
export const msSinceEvent = () => Date.now() - lastEventAt;

const handlers = new Set();
const liveHandlers = new Set();

const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(LOCK_NAME) : null;

export const isLive = () => live;

const setLive = (v) => {
  if (live === v) return;
  live = v;
  liveHandlers.forEach(fn => { try { fn(v); } catch (e) { /* a bad listener must not break the others */ } });
  if (isLeader && channel) channel.postMessage({ type: 'live', v });
};

const deliver = (p) => handlers.forEach(fn => { try { fn(p); } catch (e) { /* ignore */ } });

if (channel) {
  channel.onmessage = (e) => {
    const m = e.data || {};
    if (m.type === 'hello' && isLeader) channel.postMessage({ type: 'live', v: live });
    else if (m.type === 'verify' && isLeader) runSelfTest(false);
    else if (m.type === 'ping' && !isLeader) { lastEventAt = Date.now(); deliver(m.p); }
    else if (m.type === 'live' && !isLeader) setLive(!!m.v);
  };
}

// Receive every ping from other people (your own are filtered out). Returns an unsubscribe fn.
export const subscribe = (fn) => { handlers.add(fn); return () => handlers.delete(fn); };

// Know when the socket goes up/down. Returns an unsubscribe fn.
export const onLiveChange = (fn) => { liveHandlers.add(fn); return () => liveHandlers.delete(fn); };

function scheduleRetry() {
  if (!wanted || !isLeader || retryTimer) return;
  retryTimer = setTimeout(() => { retryTimer = null; open(); }, retryMs);
  retryMs = Math.min(retryMs * 2, RETRY_MAX_MS); // back off hard while the stream is unavailable
}

function clearSelfTest() {
  clearTimeout(testDelay); testDelay = null;
  clearTimeout(testWait); testWait = null;
  testPending = false;
}

let recovered = false; // the socket was rebuilt after a failed self-test; tell consumers to catch up once it works

// Throw the current socket away and connect again with a fresh token (what a page reload does).
function rebuild() {
  if (!wanted || !isLeader) return;
  clearSelfTest();
  clearTimeout(watchdog); watchdog = null;
  const s = socket;
  socket = null;
  try { s?.close(); } catch (e) { /* ignore */ }
  setLive(false);
  recovered = true;
  clearTimeout(retryTimer); retryTimer = null;
  if (failedTests >= REBUILD_BACKOFF_AFTER) {
    // keeps failing (stream down, blocked network...): back off instead of hammering the API
    const wait = Math.min(30000 * 2 ** (failedTests - REBUILD_BACKOFF_AFTER), 10 * 60 * 1000);
    retryTimer = setTimeout(() => { retryTimer = null; open(); }, wait);
    return;
  }
  open();
}

// Ping myself and wait for the echo. Leader only, at most once a minute.
function runSelfTest(force = false) {
  if (!wanted || !isLeader || !socket || !live || testPending || !myId) return;
  const nowMs = Date.now();
  if (!force && (nowMs - lastTestAt < SELFTEST_MIN_GAP_MS || nowMs - lastEventAt < SELFTEST_SKIP_IF_EVENT_MS)) return;
  lastTestAt = nowMs;
  testPending = true;
  const s = socket;
  clearTimeout(testWait);
  testWait = setTimeout(() => {
    testWait = null;
    if (!testPending || socket !== s) return;
    testPending = false;
    failedTests += 1;
    rebuild();
  }, SELFTEST_WAIT_MS);
  axios.post(`${STREAM_API}/api/ping/notify`, { to: [myId] }).catch(() => {
    // couldn't even publish (offline, rate limited): that says nothing about the socket, so don't judge it
    if (socket === s) { clearTimeout(testWait); testWait = null; testPending = false; }
  });
}

// Ask for a connection check now (rate limited inside). Any tab may call it; the tab that owns the
// socket does the work. Used by an open chat when the stream has been silent for a while.
export function verifyRealtime() {
  if (isLeader) runSelfTest(false);
  else if (channel) channel.postMessage({ type: 'verify' });
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (!document.hidden) verifyRealtime(); });
}
if (typeof window !== 'undefined') window.addEventListener('online', () => runSelfTest(true));

async function open() {
  if (!wanted || !isLeader || socket || starting) return;
  starting = true;
  try {
    const res = await axios.get(`${STREAM_API}/api/chat/stream`);
    if (!wanted) return;
    if (!res.data?.enabled || !res.data.tokens) return; // not available here; stay quiet
    const t = res.data.tokens;
    const { DataStreamsWebSocket } = await import('@zcatalyst/datastreams');
    if (!wanted) return;

    const s = new DataStreamsWebSocket({ url: t.url, zuid: t['wss-id'], key: t.key });
    socket = s;

    // The Data Streams client reconnects on its own (its first attempt often closes with 1006 and
    // the next one opens). So close/error only flip the status; a fresh socket (new token) is
    // built only if it stays down for a long time.
    const armWatchdog = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        if (socket !== s || live) return;
        socket = null;
        try { s.close(); } catch (e) { /* ignore */ }
        scheduleRetry();
      }, DOWN_REBUILD_MS);
    };

    s.on('open', () => {
      if (socket !== s) return; // a socket we already replaced
      clearTimeout(watchdog);
      s.subscribe('0');
      retryMs = RETRY_MIN_MS;
      lastEventAt = Date.now(); // a fresh connection isn't "silent" yet
      setLive(true);
      // Prove the connection really delivers (see the self-test notes above). The library's first
      // attempt is rejected right after "open" (key_mismatch), which cancels this via down().
      clearSelfTest();
      testDelay = setTimeout(() => { testDelay = null; runSelfTest(true); }, SELFTEST_DELAY_MS);
      if (!testPeriodic) testPeriodic = setInterval(() => { if (!document.hidden) runSelfTest(false); }, SELFTEST_EVERY_MS);
    });
    s.on('message', (evt) => {
      if (socket !== s) return; // late event from a socket we already replaced
      try { s.sendAck(); } catch (e) { /* ignore */ }
      let p = null;
      try { p = typeof evt?.data === 'string' ? JSON.parse(evt.data) : evt?.data; } catch (e) { /* ignore */ }
      lastEventAt = Date.now();
      // ANY event proves the subscription is delivering: a deaf socket receives nothing at all, and my own
      // echo can queue behind other people's events, so waiting for it specifically caused false alarms.
      if (testPending) {
        clearTimeout(testWait); testWait = null; testPending = false;
        failedTests = 0;
        if (recovered) { // we were deaf for a while: let consumers refetch what they may have missed
          recovered = false;
          deliver({ t: 'notif', to: [myId], uid: 'system' });
        }
      }
      if (p && String(p.uid) === myId) return; // my own action echoing back
      deliver(p);
      if (channel) channel.postMessage({ type: 'ping', p });
    });
    const down = () => { if (socket === s) { clearSelfTest(); setLive(false); armWatchdog(); } };
    s.on('error', down);
    s.on('close', down);
    armWatchdog(); // also covers a socket that never opens at all
  } catch (e) {
    setLive(false);
    scheduleRetry();
  } finally {
    starting = false;
  }
}

function becomeLeader() {
  isLeader = true;
  retryMs = RETRY_MIN_MS;
  open();
}

export function connect(userId) {
  myId = String(userId);
  wanted = true;
  if (channel) channel.postMessage({ type: 'hello' }); // ask a leader tab (if any) for the current state

  if (typeof navigator !== 'undefined' && navigator.locks && navigator.locks.request) {
    // Queues until this tab is the leader; held until disconnect() or the tab closes.
    navigator.locks.request(LOCK_NAME, () => new Promise((resolve) => {
      if (!wanted) { resolve(); return; }
      releaseLock = resolve;
      becomeLeader();
    })).catch(() => {});
  } else {
    becomeLeader(); // no Web Locks: behave as before, one socket for this tab
  }
}

export function disconnect() {
  clearTimeout(watchdog); watchdog = null;
  clearSelfTest(); clearInterval(testPeriodic); testPeriodic = null;
  failedTests = 0; recovered = false; lastTestAt = 0;
  wanted = false;
  clearTimeout(retryTimer); retryTimer = null;
  retryMs = RETRY_MIN_MS;
  const s = socket;
  socket = null;
  try { s?.close(); } catch (e) { /* ignore */ }
  if (releaseLock) { releaseLock(); releaseLock = null; }
  const wasLeader = isLeader;
  isLeader = false;
  if (wasLeader) { live = false; if (channel) channel.postMessage({ type: 'live', v: false }); }
  liveHandlers.forEach(fn => { try { fn(false); } catch (e) { /* ignore */ } });
}

// Tell these people (user ids) they have something new. Only when the shared socket is live, so
// no request is spent while the stream is unavailable.
export function pingNotify(userIds) {
  const to = [...new Set((userIds || []).map(String))].slice(0, 50);
  if (!live || !to.length) return;
  axios.post(`${STREAM_API}/api/ping/notify`, { to }).catch(() => {});
}
