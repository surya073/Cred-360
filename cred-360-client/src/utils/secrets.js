// On-demand access to password secrets.
//
// List endpoints never include decrypted passwords. A secret is fetched only when someone clicks
// Show or Copy: one request, access checked and audited server-side, never cached. The value
// lives only in the component that asked for it and is dropped after AUTO_HIDE_MS.
import api from '../services/api';

const API = '/server/cred_360_function';
export const AUTO_HIDE_MS = 30 * 1000;

export async function fetchSecret(passwordId, purpose = 'view') {
  const res = await api.post(`${API}/api/passwords/${passwordId}/reveal`, { purpose });
  return res.data?.password ?? '';
}

// Clear the clipboard after a while, but only if it still holds what we put there (we never wipe
// something the user copied afterwards). Browsers that block clipboard reads skip the clear.
function scheduleClipboardClear(value, ms = AUTO_HIDE_MS) {
  setTimeout(async () => {
    try {
      if (!navigator.clipboard?.readText) return;
      const current = await navigator.clipboard.readText();
      if (current === value) await navigator.clipboard.writeText('');
    } catch (e) { /* permission denied or page not focused: leave it */ }
  }, ms);
}

export async function copySecret(passwordId) {
  const value = await fetchSecret(passwordId, 'copy');
  await navigator.clipboard.writeText(value);
  scheduleClipboardClear(value);
}

// An earlier version of a password (password history). Same rules: on demand, audited, never cached.
export async function fetchHistorySecret(passwordId, historyId) {
  const res = await api.post(`${API}/api/passwords/${passwordId}/history/${historyId}/reveal`, {});
  return res.data?.password ?? '';
}

export async function copyHistorySecret(passwordId, historyId) {
  const value = await fetchHistorySecret(passwordId, historyId);
  await navigator.clipboard.writeText(value);
  scheduleClipboardClear(value);
}

// Copy any already-visible text (usernames etc.), not secrets.
export async function copyText(text) {
  await navigator.clipboard.writeText(String(text ?? ''));
}

// Cryptographically strong password generator (replaces Math.random based ones).
export function generatePassword(length = 16) {
  const sets = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%^&*-_=+?'];
  const all = sets.join('');
  const pick = (chars) => {
    const max = 256 - (256 % chars.length); // avoid modulo bias
    const buf = new Uint8Array(1);
    let b;
    do { crypto.getRandomValues(buf); b = buf[0]; } while (b >= max);
    return chars[b % chars.length];
  };
  const out = sets.map(pick); // at least one of each class
  while (out.length < length) out.push(pick(all));
  for (let i = out.length - 1; i > 0; i--) { // Fisher–Yates with crypto randomness
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    const j = buf[0] % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out.join('');
}
