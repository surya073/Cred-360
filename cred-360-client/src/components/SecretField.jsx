import React, { useEffect, useRef, useState } from 'react';
import { RiEyeLine, RiEyeOffLine, RiFileCopyLine, RiLoader4Line } from 'react-icons/ri';
import { fetchSecret, copySecret, AUTO_HIDE_MS } from '../utils/secrets';

// Masked password with Show and Copy. The secret is fetched from the server only on click, held in
// this component's state alone and forgotten after AUTO_HIDE_MS or when the component unmounts.
//
//   <SecretField passwordId={id} />                 normal
//   <SecretField passwordId={id} disabled />        paused item: mask only, no actions
//   <SecretField passwordId={id} onError={fn} />    report failures (e.g. to a toast)
export default function SecretField({ passwordId, disabled = false, size = 14, onError, onCopied }) {
  const [value, setValue]     = useState(null);
  const [busy, setBusy]       = useState(false);
  const [copied, setCopied]   = useState(false);
  const hideTimer = useRef(null);
  const alive = useRef(true);

  useEffect(() => () => { alive.current = false; clearTimeout(hideTimer.current); }, []);
  // A different password in the same slot must never show the previous one's secret.
  useEffect(() => { setValue(null); }, [passwordId]);

  const fail = (e) => {
    const msg = e?.response?.data?.error || e?.message || 'Could not load the password';
    if (onError) onError(msg);
  };

  const toggle = async () => {
    if (value !== null) { setValue(null); clearTimeout(hideTimer.current); return; }
    setBusy(true);
    try {
      const v = await fetchSecret(passwordId, 'view');
      if (!alive.current) return;
      setValue(v);
      clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => alive.current && setValue(null), AUTO_HIDE_MS);
    } catch (e) { fail(e); } finally { if (alive.current) setBusy(false); }
  };

  const copy = async () => {
    setBusy(true);
    try {
      await copySecret(passwordId);
      if (!alive.current) return;
      setCopied(true);
      if (onCopied) onCopied();
      setTimeout(() => alive.current && setCopied(false), 1500);
    } catch (e) { fail(e); } finally { if (alive.current) setBusy(false); }
  };

  if (disabled) {
    return <span className="pw-field"><span className="pw-value blurred-field" aria-label="Password hidden">••••••••</span></span>;
  }

  const shown = value !== null;
  return (
    <span className="pw-field">
      <span className="pw-value" aria-live="polite">{shown ? value : '••••••••'}</span>
      <button type="button" className="icon-btn" onClick={toggle} disabled={busy}
        title={shown ? 'Hide' : 'Show'} aria-label={shown ? 'Hide password' : 'Show password'}>
        {busy && !shown ? <RiLoader4Line size={size} className="spin" /> : shown ? <RiEyeOffLine size={size} /> : <RiEyeLine size={size} />}
      </button>
      <button type="button" className="icon-btn" onClick={copy} disabled={busy}
        title="Copy password (clipboard clears after 30 s)" aria-label="Copy password">
        <RiFileCopyLine size={size} />
      </button>
      {copied && <span className="copied-badge">Copied!</span>}
    </span>
  );
}
