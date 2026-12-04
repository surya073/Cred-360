import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  RiHistoryLine, RiArrowDownSLine, RiEyeLine, RiEyeOffLine, RiFileCopyLine, RiArrowGoBackLine, RiLoader4Line,
} from 'react-icons/ri';
import api from '../services/api';
import { fetchHistorySecret, copyHistorySecret, AUTO_HIDE_MS } from '../utils/secrets';
import { formatDateTime, formatRelative } from '../utils/dateHelper';
import '../styles/password-history.css';

// Earlier versions of one password, shown in its edit form. Server: cred_360_function/passwordHistory.js
// Only people with edit access get the list. Old values are fetched one at a time on click (audited),
// held in this component only, and hidden again after AUTO_HIDE_MS.

const API = '/server/cred_360_function';
const STRENGTH = { strong: 'Strong', moderate: 'Moderate', weak: 'Weak' };
const errMsg = (e, fb) => e?.response?.data?.error || e?.response?.data?.message || fb;

function Row({ passwordId, entry, onError, onRestore, restoring }) {
  const [value, setValue] = useState(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const timer = useRef(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; clearTimeout(timer.current); }, []);

  const toggle = async () => {
    if (value !== null) { setValue(null); clearTimeout(timer.current); return; }
    setBusy(true);
    try {
      const v = await fetchHistorySecret(passwordId, entry.ROWID);
      if (!alive.current) return;
      setValue(v);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => alive.current && setValue(null), AUTO_HIDE_MS);
    } catch (e) { onError(errMsg(e, 'Could not show this version')); } finally { if (alive.current) setBusy(false); }
  };
  const copy = async () => {
    setBusy(true);
    try {
      await copyHistorySecret(passwordId, entry.ROWID);
      if (!alive.current) return;
      setCopied(true);
      setTimeout(() => alive.current && setCopied(false), 1500);
    } catch (e) { onError(errMsg(e, 'Could not copy this version')); } finally { if (alive.current) setBusy(false); }
  };

  return (
    <li className="ph-row">
      <div className="ph-row-main">
        <div className="ph-row-top">
          <span className="ph-when" title={formatDateTime(entry.changed_time)}>{formatRelative(entry.changed_time)}</span>
          <span className={`ph-strength ph-${entry.strength}`}>{STRENGTH[entry.strength] || entry.strength}</span>
          {entry.same_as_current && <span className="ph-tag">Same as current</span>}
        </div>
        <span className="ph-who">
          Replaced by {entry.changed_by_name}{entry.source === 'restore' ? ' (when restoring an older version)' : ''}
        </span>
        <code className={`ph-value${value !== null ? ' is-shown' : ''}`}>{value !== null ? value : '••••••••••'}</code>
      </div>
      <div className="ph-actions">
        {confirm ? (
          <>
            <span className="ph-confirm-text">Make this the current password?</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setConfirm(false)} disabled={restoring}>No</button>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => onRestore(entry)} disabled={restoring}>
              {restoring ? 'Restoring…' : 'Restore'}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="ph-icon" onClick={toggle} disabled={busy} title={value !== null ? 'Hide' : 'Show'} aria-label={value !== null ? 'Hide this version' : 'Show this version'}>
              {busy ? <RiLoader4Line className="ph-spin" /> : value !== null ? <RiEyeOffLine /> : <RiEyeLine />}
            </button>
            <button type="button" className="ph-icon" onClick={copy} disabled={busy} title={copied ? 'Copied' : 'Copy'} aria-label="Copy this version">
              <RiFileCopyLine />{copied && <span className="ph-copied">Copied</span>}
            </button>
            {!entry.same_as_current && (
              <button type="button" className="btn btn-secondary btn-sm ph-restore" onClick={() => setConfirm(true)}>
                <RiArrowGoBackLine size={14} /> Restore
              </button>
            )}
          </>
        )}
      </div>
    </li>
  );
}

export default function PasswordHistory({ passwordId, onRestored, onError }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState({ loading: false, data: null, error: '', keep: 10, since: null });
  const [restoringId, setRestoringId] = useState(null);

  const load = useCallback(async () => {
    setState(s => ({ ...s, loading: true, error: '' }));
    try {
      const r = await api.get(`${API}/api/passwords/${passwordId}/history`, { fresh: true });
      setState({ loading: false, data: r.data.data || [], error: '', keep: r.data.keep || 10, since: r.data.current_since });
    } catch (e) {
      const status = e?.response?.status;
      setState(s => ({ ...s, loading: false, error: status === 404 ? 'You need edit access to see earlier versions.' : errMsg(e, 'Could not load the history.') }));
    }
  }, [passwordId]);

  useEffect(() => { setOpen(false); setState({ loading: false, data: null, error: '', keep: 10, since: null }); }, [passwordId]);
  useEffect(() => { if (open && state.data === null && !state.loading && !state.error) load(); }, [open, state.data, state.loading, state.error, load]);

  const restore = async (entry) => {
    setRestoringId(entry.ROWID);
    try {
      await api.post(`${API}/api/passwords/${passwordId}/history/${entry.ROWID}/restore`, {});
      onRestored && onRestored(entry);
    } catch (e) {
      onError && onError(errMsg(e, 'Restore failed'));
      setRestoringId(null);
    }
  };

  const n = state.data?.length;
  return (
    <section className={`ph${open ? ' is-open' : ''}`}>
      <button type="button" className="ph-head" onClick={() => setOpen(o => !o)} aria-expanded={open}>
        <RiHistoryLine size={16} aria-hidden="true" />
        <span>Password history</span>
        {n > 0 && <span className="ph-count">{n}</span>}
        <RiArrowDownSLine size={18} className="ph-chev" aria-hidden="true" />
      </button>
      {open && (
        <div className="ph-body">
          {state.since && <p className="ph-note">Current password set {formatRelative(state.since)}.</p>}
          {state.loading && !state.data ? (
            <div className="ph-skel" />
          ) : state.error ? (
            <p className="ph-note ph-err">{state.error} <button type="button" className="ph-link" onClick={load}>Try again</button></p>
          ) : !n ? (
            <p className="ph-note">No earlier versions yet. When the password changes, the old one is kept here (last {state.keep}).</p>
          ) : (
            <ul className="ph-list">
              {state.data.map(e => (
                <Row key={e.ROWID} passwordId={passwordId} entry={e} onError={(m) => onError && onError(m)}
                  onRestore={restore} restoring={restoringId === e.ROWID} />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
