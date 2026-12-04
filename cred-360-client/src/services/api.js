// Thin wrapper around axios that removes redundant GET traffic:
//  1. In-flight de-duplication – identical concurrent GETs share one request.
//  2. Short TTL cache – repeat GETs (e.g. /categories, /users, /profile/info that
//     several pages/modals all load) are served from memory.
//  3. Automatic invalidation – any successful write (POST/PUT/PATCH/DELETE) clears
//     the cache so the next read is fresh.
//
// Usage is identical to axios:  api.get(url, config), api.post(url, body) ...
// Pass `{ fresh: true }` in the GET config to force a network call (e.g. refresh buttons).
import axios from 'axios';
import { pingNotify } from './realtime';

const DEFAULT_TTL = 30 * 1000;

// Slow-changing reference data lives longer in memory (any write by this user still clears it).
const LONG_TTL = 5 * 60 * 1000;
const LONG_TTL_URLS = [/\/api\/categories(\?|$)/, /\/api\/roles(\?|$)/, /\/api\/userinfo(\?|$)/, /\/api\/profile\/info(\?|$)/];
const ttlFor = (url) => (LONG_TTL_URLS.some((re) => re.test(url)) ? LONG_TTL : DEFAULT_TTL);

// Endpoints that change without the current user acting on them
// (other users' activity) – de-dupe in-flight only, never cache.
const NO_CACHE = [
  /\/messages(\?|$)/,
  /\/chat\/stream/,
  /\/notifications/,
  /\/passwords\/health/,
  /\/credential-sets/,
  /\/unread-counts/,
  /\/shares\/validate\//,
  /\/activity-logs(\?|$)/, // the log list itself (analytics may use the cache)
  /\/shares\/received/,
  /\/shares\/folders\/received/,
  /\/access-requests/,              // other people approve / request
];

const cache    = new Map(); // key -> { expires, data, status, headers }
const inflight = new Map(); // key -> Promise

const keyOf = (url, config = {}) =>
  url + (config.params ? '?' + JSON.stringify(config.params) : '');

// Each consumer gets its own copy so in-place mutation (sort, push…) can't leak.
// Binary bodies (responseType 'blob' / 'arraybuffer') are passed through: JSON round-tripping
// would turn a Blob into {}.
const isBinary = (v) => (typeof Blob !== 'undefined' && v instanceof Blob) || v instanceof ArrayBuffer;
const clone = (v) => (v === undefined || v === null || isBinary(v) ? v : JSON.parse(JSON.stringify(v)));
const toResponse = (entry) => ({
  data: clone(entry.data),
  status: entry.status,
  headers: entry.headers,
});

export const clearApiCache = () => cache.clear();

// Local UI preview only (REACT_APP_PREVIEW=1): no backend, so serve demo data.
const PREVIEW = process.env.NODE_ENV !== 'production' && process.env.REACT_APP_PREVIEW === '1';
const previewData = (url) => {
  if (/\/api\/dashboard(\?|$)/.test(url)) {
    return {
      success: true,
      stats: { totalPasswords: 48, sharedPasswords: 17, expiredShares: 3, totalTeams: 4, totalFolders: 9, totalUsers: 22, passwordDelta: 12 },
      recentPasswords: [
        { name: 'Figma', category: 'Design', username: 'alex', url: 'figma.com', strength: 'strong', created_time: '2026-10-28' },
        { name: 'Grammarly', category: 'Tools', username: 'alex', url: 'grammarly.com', strength: 'moderate', created_time: '2026-10-25' },
        { name: 'Blender', category: 'Design', username: 'alex', url: 'blender.org', strength: 'weak', created_time: '2026-10-20' },
        { name: 'GitHub', category: 'Dev', username: 'alex', url: 'github.com', strength: 'strong', created_time: '2026-10-18' },
        { name: 'Slack', category: 'Chat', username: 'alex', url: 'slack.com', strength: 'moderate', created_time: '2026-10-12' },
        { name: 'AWS Console', category: 'Cloud', username: 'alex', url: 'aws.amazon.com', strength: 'strong', created_time: '2026-10-05' },
      ],
      monthlyData: [
        { name: 'Jun', Passwords: 5 }, { name: 'Jul', Passwords: 9 }, { name: 'Aug', Passwords: 4 },
        { name: 'Sep', Passwords: 8 }, { name: 'Oct', Passwords: 14 }, { name: 'Nov', Passwords: 8 },
      ],
      shareTypeData: [{ name: 'User', value: 9 }, { name: 'Team', value: 5 }, { name: 'External', value: 3 }],
      healthData: { score: 82, strong: 30, moderate: 12, weak: 6 },
      teamData: [{ name: 'Engineering', count: 18 }, { name: 'Design', count: 11 }, { name: 'Ops', count: 7 }],
      recommendations: [],
    };
  }
  return null;
};

const get = (url, config = {}) => {
  if (PREVIEW) {
    const mock = previewData(url);
    if (mock) {
      // honours the preview latency switch (services/previewMock) so loading states can be reviewed
      let ms = 0;
      try { ms = Math.min(30000, Number(localStorage.getItem('ks-preview-latency')) || 0); } catch { /* ignore */ }
      return new Promise((r) => setTimeout(() => r({ data: mock, status: 200, headers: {} }), ms));
    }
  }
  const { fresh, ttl, ...axiosConfig } = config;
  const key = keyOf(url, axiosConfig);
  // Binary responses (screenshots, files) are never cached in memory.
  const binary = axiosConfig.responseType && axiosConfig.responseType !== 'json';
  const cacheable = !binary && !NO_CACHE.some((re) => re.test(url));

  if (!fresh && cacheable) {
    const hit = cache.get(key);
    if (hit && hit.expires > Date.now()) return Promise.resolve(toResponse(hit));
  }

  if (inflight.has(key)) return inflight.get(key).then(toResponse);

  const p = axios.get(url, axiosConfig).then((res) => {
    const entry = { data: res.data, status: res.status, headers: res.headers };
    if (cacheable) cache.set(key, { ...entry, expires: Date.now() + (ttl ?? ttlFor(url)) });
    return entry;
  });
  inflight.set(key, p);
  const done = () => inflight.delete(key);
  p.then(done, done);
  return p.then(toResponse);
};

// Writes that cannot change anything other pages display (chat traffic, socket pings, read
// receipts). Without this exemption every chat message wiped the whole GET cache and made
// unrelated pages refetch.
const KEEP_CACHE = [/\/teams\/[^/]+\/messages(\/|$)/, /\/api\/ping$/, /\/api\/passwords\/\d+\/reveal$/, /\/api\/passwords\/export$/];

// Writes whose effect is limited to a few endpoints: drop only those cached GETs instead of the
// whole cache, so marking a notification read or starring a password doesn't make every page refetch.
// [write url pattern, cached GET urls it can change (null = none)]
const TARGETED = [
  [/\/api\/notifications(\/|\?|$)/, /\/api\/notifications/],              // mark read, dismiss
  [/\/api\/passwords\/\d+\/favorite$/, /\/api\/passwords\/favorites/],     // star / unstar
  [/\/api\/passwords\/breach-check$/, null],                               // a read that happens to be a POST
  [/\/api\/auth\/reset-password$/, null],                                  // sends an e-mail, changes no data
  [/\/teams\/[^/]+\/polls$/, null],                                        // chat content (never cached)
  [/\/api\/bug-reports(\/|$)/, /\/api\/bug-reports/],
];
const dropCached = (re) => { [...cache.keys()].forEach((k) => { if (re.test(k)) cache.delete(k); }); };

const write = (method) => (...args) =>
  axios[method](...args).then((res) => {
    const url = String(args[0]);
    const targeted = TARGETED.find(([re]) => re.test(url));
    if (targeted) { if (targeted[1]) dropCached(targeted[1]); }
    else if (!KEEP_CACHE.some((re) => re.test(url))) clearApiCache();
    // Actions that notify other people return their user ids; relay a content-free live ping.
    if (Array.isArray(res.data?.notify_to) && res.data.notify_to.length) pingNotify(res.data.notify_to);
    return res;
  });

const api = {
  get,
  post:   write('post'),
  put:    write('put'),
  patch:  write('patch'),
  delete: write('delete'),
};

export default api;
