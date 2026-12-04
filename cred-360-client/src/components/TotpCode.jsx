import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RiShieldKeyholeLine, RiLoader4Line, RiFileCopyLine, RiCheckLine } from 'react-icons/ri';
import { fetchTotpCode, formatCode } from '../utils/totp';
import '../styles/totp.css';

// "2FA" chip for a password that has a two-factor key. Click shows the current code with a countdown,
// refreshes it when it rolls over, and hides itself after SHOW_MS. Click the code to copy it.
//   <TotpCode passwordId={id} onError={fn} />
const SHOW_MS = 2 * 60 * 1000;

export default function TotpCode({ passwordId, onError, compact = false }) {
  const [data, setData] = useState(null);   // { code, remaining, period, at }
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState(0);
  const [copied, setCopied] = useState(false);
  const alive = useRef(true);
  const hideAt = useRef(0);
  useEffect(() => () => { alive.current = false; }, []);
  useEffect(() => { setData(null); }, [passwordId]);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const d = await fetchTotpCode(passwordId);
      if (!alive.current) return;
      setData({ ...d, at: Date.now() });
      setLeft(d.remaining);
    } catch (e) {
      if (!alive.current) return;
      setData(null);
      onError && onError(e?.response?.data?.error || 'Could not get the 2FA code');
    } finally { if (alive.current) setBusy(false); }
  }, [passwordId, onError]);

  // Tick the countdown; fetch the next code when it rolls over; hide after SHOW_MS.
  useEffect(() => {
    if (!data) return undefined;
    const t = setInterval(() => {
      if (Date.now() > hideAt.current) { setData(null); return; }
      const l = data.remaining - Math.floor((Date.now() - data.at) / 1000);
      if (l <= 0) load(); else setLeft(l);
    }, 500);
    return () => clearInterval(t);
  }, [data, load]);

  const open = () => {
    if (data) { setData(null); return; }
    hideAt.current = Date.now() + SHOW_MS;
    load();
  };

  const copy = async () => {
    if (!data) return;
    try {
      await navigator.clipboard.writeText(data.code);
      setCopied(true);
      setTimeout(() => alive.current && setCopied(false), 1400);
    } catch { onError && onError('Could not copy'); }
  };

  if (!data) {
    return (
      <button type="button" className={`totp-chip${compact ? ' is-compact' : ''}`} onClick={open} disabled={busy}
        title="Show the current 2FA code" aria-label="Show the current 2FA code">
        {busy ? <RiLoader4Line className="totp-spin" size={13} /> : <RiShieldKeyholeLine size={13} />}
        <span>2FA</span>
      </button>
    );
  }

  const pct = Math.max(0, Math.min(1, left / data.period));
  const r = 7, c = 2 * Math.PI * r;
  return (
    <span className={`totp-live${left <= 5 ? ' is-ending' : ''}`}>
      <button type="button" className="totp-code" onClick={copy} title="Copy code" aria-label={`2FA code ${data.code}. Copy`}>
        {formatCode(data.code)}
        {copied ? <RiCheckLine size={13} /> : <RiFileCopyLine size={13} />}
      </button>
      <svg className="totp-ring" viewBox="0 0 18 18" aria-label={`${left} seconds left`} role="img">
        <circle cx="9" cy="9" r={r} className="totp-ring-track" />
        <circle cx="9" cy="9" r={r} className="totp-ring-bar" strokeDasharray={c} strokeDashoffset={c * (1 - pct)} />
      </svg>
      <button type="button" className="totp-close" onClick={() => setData(null)} aria-label="Hide 2FA code" title="Hide">×</button>
    </span>
  );
}
