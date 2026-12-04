import React, { useRef, useState } from 'react';
import { RiShieldKeyholeLine, RiImageLine, RiDeleteBinLine, RiRefreshLine } from 'react-icons/ri';
import TotpCode from './TotpCode';
import { saveTotpKey, removeTotpKey, readQrFromImage, formatCode } from '../utils/totp';
import '../styles/totp.css';

// Two-factor section of the edit form (owner only). The key is sent once on Save and never shown again.
export default function TotpSetup({ passwordId, hasTotp, onChange, onError, onSuccess }) {
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [preview, setPreview] = useState(null); // code returned right after saving
  const fileRef = useRef(null);
  const err = (e, fb) => onError && onError(e?.response?.data?.error || e?.message || fb);

  const save = async () => {
    setBusy(true);
    try {
      const r = await saveTotpKey(passwordId, key);
      setKey('');
      setEditing(false);
      setPreview(r);
      onChange && onChange(true);
      onSuccess && onSuccess('Two-factor key saved. Check the code matches the one the site expects.');
    } catch (e) { err(e, 'Could not save the key'); } finally { setBusy(false); }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await removeTotpKey(passwordId);
      setConfirmRemove(false);
      setPreview(null);
      onChange && onChange(false);
      onSuccess && onSuccess('Two-factor key removed');
    } catch (e) { err(e, 'Could not remove the key'); } finally { setBusy(false); }
  };

  const fromImage = async (file) => {
    if (!file) return;
    try { setKey(await readQrFromImage(file)); } catch (e) { err(e, 'Could not read that image'); }
    if (fileRef.current) fileRef.current.value = '';
  };

  // Paste a screenshot straight into the key box.
  const onPaste = (e) => {
    const img = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
    if (img) { e.preventDefault(); fromImage(img.getAsFile()); }
  };

  return (
    <section className="totp-setup">
      <div className="totp-setup-head">
        <RiShieldKeyholeLine size={16} aria-hidden="true" />
        <b>Two-factor code (2FA)</b>
        {hasTotp && !editing && <span className="totp-on">On</span>}
      </div>

      {hasTotp && !editing ? (
        <div className="totp-setup-row">
          <span className="totp-setup-label">Current code</span>
          <TotpCode passwordId={passwordId} onError={onError} />
          {preview && <span className="totp-hint">Saved. The code was {formatCode(preview.code)} when you saved it.</span>}
          <div className="totp-setup-actions">
            {confirmRemove ? (
              <>
                <span className="totp-hint">Remove the key? Codes stop working here.</span>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirmRemove(false)} disabled={busy}>Keep</button>
                <button type="button" className="btn btn-danger btn-sm" onClick={remove} disabled={busy}>{busy ? 'Removing…' : 'Remove'}</button>
              </>
            ) : (
              <>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing(true)}><RiRefreshLine size={14} /> Replace key</button>
                <button type="button" className="btn btn-secondary btn-sm totp-remove" onClick={() => setConfirmRemove(true)}><RiDeleteBinLine size={14} /> Remove</button>
              </>
            )}
          </div>
        </div>
      ) : editing || !hasTotp ? (
        editing ? (
          <div className="totp-setup-form">
            <p className="totp-hint">
              On the site's 2-step setup page, choose “can't scan the code?” to see the setup key, or take a screenshot of the QR code.
              The key is encrypted and never shown again; people you share this password with see only the 6-digit code.
            </p>
            <div className="totp-input-row">
              <input className="form-input" value={key} onChange={e => setKey(e.target.value)} onPaste={onPaste}
                placeholder="Setup key (e.g. JBSW Y3DP EHPK 3PXP) or otpauth:// link" autoComplete="off" spellCheck={false} />
              <button type="button" className="btn btn-secondary" onClick={() => fileRef.current?.click()} title="Read the QR code from an image">
                <RiImageLine size={15} /> QR image
              </button>
              <input ref={fileRef} type="file" accept="image/*" hidden onChange={e => fromImage(e.target.files?.[0])} />
            </div>
            {/^otpauth:/i.test(key) && <span className="totp-hint">QR code read. Save to use it.</span>}
            <div className="totp-setup-actions">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setEditing(false); setKey(''); }} disabled={busy}>Cancel</button>
              <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={busy || !key.trim()}>{busy ? 'Saving…' : 'Save key'}</button>
            </div>
          </div>
        ) : (
          <div className="totp-setup-row">
            <span className="totp-hint">Keep the site's 2FA code with this password so the people you share it with can sign in too.</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing(true)}><RiShieldKeyholeLine size={14} /> Add 2FA key</button>
          </div>
        )
      ) : null}
    </section>
  );
}
