import axios from '../services/api';

// Leaked-password checks against Have I Been Pwned's Pwned Passwords range API (k-anonymity):
// only the first 5 hex characters of the password's SHA-1 hash are sent, never the password or the
// full hash. Vault-wide checks run on the server (it holds the secrets); the typed password in the
// add/edit form is checked from the browser.

const API = '/server/cred_360_function';
const RANGE = 'https://api.pwnedpasswords.com/range/';
export const BREACH_EVENT = 'cred360:breach-updated';

const sha1Hex = async (text) => {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
};

// How many times this password appears in known breaches (0 = not found). Throws if unreachable.
export async function pwnedCount(password, { signal } = {}) {
  if (!password) return 0;
  const hash = await sha1Hex(password);
  const res = await fetch(RANGE + hash.slice(0, 5), { headers: { 'Add-Padding': 'true' }, signal });
  if (!res.ok) throw new Error(`Breach service error ${res.status}`);
  const suffix = hash.slice(5);
  for (const line of (await res.text()).split('\n')) {
    const [s, n] = line.trim().split(':');
    if (s === suffix) return parseInt(n, 10) || 0;
  }
  return 0;
}

// Vault results ({ breached: { [passwordId]: count }, checked, checked_at }) are kept for the browser
// session only, per user. They hold ids and counts, never secrets.
const key = (userId) => `cred360.breach.${userId || 'anon'}`;

export function readBreachResults(userId) {
  try { return JSON.parse(sessionStorage.getItem(key(userId)) || 'null'); } catch { return null; }
}

export async function runVaultBreachCheck(userId) {
  const res = await axios.post(`${API}/api/passwords/breach-check`, {});
  const result = {
    breached: res.data?.breached || {},
    checked: res.data?.checked || 0,
    checked_at: res.data?.checked_at || new Date().toISOString(),
  };
  try { sessionStorage.setItem(key(userId), JSON.stringify(result)); } catch { /* storage blocked */ }
  window.dispatchEvent(new CustomEvent(BREACH_EVENT, { detail: result }));
  return result;
}

// After a password is edited its old breach result no longer applies.
export function forgetBreachResult(userId, passwordId) {
  const cur = readBreachResults(userId);
  if (!cur || !cur.breached[passwordId]) return;
  delete cur.breached[passwordId];
  try { sessionStorage.setItem(key(userId), JSON.stringify(cur)); } catch { /* storage blocked */ }
  window.dispatchEvent(new CustomEvent(BREACH_EVENT, { detail: cur }));
}

export const formatCount = (n) => Number(n || 0).toLocaleString();
