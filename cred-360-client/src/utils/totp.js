import api from '../services/api';

// Two-factor (TOTP) codes. Server: cred_360_function/totp.js. The setup key goes to the server once
// and never comes back; the browser only ever receives the current code.

const API = '/server/cred_360_function';

export async function fetchTotpCode(passwordId) {
  const r = await api.post(`${API}/api/passwords/${passwordId}/totp/code`, {});
  return r.data; // { code, remaining, period, digits, issuer }
}

export async function saveTotpKey(passwordId, key) {
  const r = await api.put(`${API}/api/passwords/${passwordId}/totp`, { key });
  return r.data;
}

export async function removeTotpKey(passwordId) {
  await api.delete(`${API}/api/passwords/${passwordId}/totp`);
}

// "123456" -> "123 456"
export const formatCode = (c) => (c && c.length >= 6 ? `${c.slice(0, Math.ceil(c.length / 2))} ${c.slice(Math.ceil(c.length / 2))}` : c || '');

// Read an authenticator QR code from an image (a screenshot of the site's 2FA setup page).
// Decoded in the browser; only the resulting text is sent to the server.
export async function readQrFromImage(file) {
  const { default: jsQR } = await import('jsqr');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('That file is not an image'));
      i.src = url;
    });
    const scale = Math.min(1, 2000 / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const res = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'attemptBoth' });
    if (!res || !res.data) throw new Error('No QR code found in that image');
    return res.data;
  } finally {
    URL.revokeObjectURL(url);
  }
}
