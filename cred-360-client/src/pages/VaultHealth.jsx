import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  RiHeartPulseLine, RiRefreshLine, RiSpyLine, RiShieldCheckLine, RiErrorWarningLine, RiLockLine,
  RiKeyLine, RiArrowRightSLine, RiFileCopyLine, RiTimeLine, RiCalendarCloseLine, RiShieldLine,
} from 'react-icons/ri';
import api from '../services/api';
import Toast, { useToast } from '../components/Toast';
import { useAuth } from '../context/AuthContext';
import { runVaultBreachCheck } from '../utils/breach';
import { formatRelative } from '../utils/dateHelper';
import '../styles/vault-health.css';

// Vault health report for the signed-in user's own passwords.
// Server: cred_360_function/health.js (same score as the dashboard card). No secrets reach this page.

const API = '/server/cred_360_function';

const ISSUES = {
  breached:    { label: 'Breached',          tone: 'danger',  icon: RiSpyLine,           tip: 'Found in a known data breach. Change it everywhere it is used.' },
  weak:        { label: 'Weak',              tone: 'danger',  icon: RiErrorWarningLine,  tip: 'Too short or too simple. Use 12+ characters with mixed types.' },
  reused:      { label: 'Reused',            tone: 'danger',  icon: RiFileCopyLine,      tip: 'The same password is used on more than one entry.' },
  unencrypted: { label: 'Not encrypted',     tone: 'warning', icon: RiLockLine,          tip: 'Saved before encryption was added. Encrypt it with one click.' },
  expired:     { label: 'Expired',           tone: 'warning', icon: RiCalendarCloseLine, tip: 'Past the expiry date you set.' },
  moderate:    { label: 'Could be stronger', tone: 'warning', icon: RiShieldLine,        tip: 'Fair, but a longer or more varied password is safer.' },
  old:         { label: 'Over a year old',   tone: 'neutral', icon: RiTimeLine,          tip: 'Not changed in more than a year.' },
};
const ORDER = ['breached', 'weak', 'reused', 'unencrypted', 'expired', 'moderate', 'old'];

const grade = (s) => (s >= 90 ? { label: 'Excellent', tone: 'success' }
  : s >= 75 ? { label: 'Good', tone: 'success' }
  : s >= 50 ? { label: 'Needs attention', tone: 'warning' }
  : { label: 'At risk', tone: 'danger' });

const errMsg = (e, fb) => e?.response?.data?.error || e?.response?.data?.message || fb;

function ScoreRing({ score, tone }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  return (
    <div className={`vh-ring vh-tone-${tone}`} role="img" aria-label={`Health score ${score} out of 100`}>
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle className="vh-ring-track" cx="60" cy="60" r={r} />
        <circle className="vh-ring-bar" cx="60" cy="60" r={r}
          strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0, Math.min(100, score)) / 100)} />
      </svg>
      <div className="vh-ring-text"><strong>{score}</strong><small>/100</small></div>
    </div>
  );
}

export default function VaultHealth() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { toasts, toast, removeToast } = useToast();
  const [params, setParams] = useSearchParams();
  const issue = ORDER.includes(params.get('issue')) ? params.get('issue') : 'all';

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(''); // 'breach' | 'encrypt'

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const r = await api.get(`${API}/api/passwords/health`, { fresh: true });
      setData(r.data);
    } catch (e) {
      setError(errMsg(e, 'Could not load the health report.'));
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const setIssue = (k) => {
    const next = new URLSearchParams(params);
    if (k === 'all') next.delete('issue'); else next.set('issue', k);
    setParams(next, { replace: true });
  };

  const checkBreaches = async () => {
    setBusy('breach');
    try {
      const r = await runVaultBreachCheck(user?.user_id);
      const n = Object.keys(r.breached || {}).length;
      if (n) toast.error(`${n} password${n === 1 ? '' : 's'} found in known breaches.`);
      else toast.success(`Checked ${r.checked} password${r.checked === 1 ? '' : 's'}. None found in breaches.`);
      await load();
    } catch (e) {
      toast.error(errMsg(e, 'Breach check failed.'));
    } finally { setBusy(''); }
  };

  const encryptLegacy = async () => {
    setBusy('encrypt');
    try {
      const r = await api.post(`${API}/api/passwords/health/encrypt-legacy`, {});
      toast.success(`Encrypted ${r.data.encrypted} password${r.data.encrypted === 1 ? '' : 's'}.`);
      await load();
    } catch (e) {
      toast.error(errMsg(e, 'Encryption failed.'));
    } finally { setBusy(''); }
  };

  const items = useMemo(() => data?.items || [], [data]);
  const nameById = useMemo(() => Object.fromEntries(items.map(i => [i.id, i.name])), [items]);
  const groupMembers = useMemo(() => {
    const g = {};
    items.forEach(i => { if (i.reuse_group) (g[i.reuse_group] = g[i.reuse_group] || []).push(i.id); });
    return g;
  }, [items]);
  const shown = useMemo(() => items
    .filter(i => i.issues.length && (issue === 'all' || i.issues.includes(issue)))
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name)), [items, issue]);

  const counts = data?.counts || {};
  const g = grade(data?.score ?? 100);
  const checkedAt = data?.breach_checked_time;
  const neverChecked = data && data.assessed > 0 && !checkedAt;

  return (
    <div className="vh-page">
      <Toast toasts={toasts} removeToast={removeToast} />

      <div className="vh-header">
        <div>
          <h1 className="page-title">Vault health</h1>
          <p className="page-subtitle">How safe your own passwords are, and what to fix first.</p>
        </div>
        <div className="vh-header-actions">
          <button type="button" className="btn btn-secondary vh-icon-btn" onClick={load} disabled={loading} aria-label="Refresh" title="Refresh">
            <RiRefreshLine size={16} className={loading ? 'vh-spin' : ''} />
          </button>
          <button type="button" className="btn btn-primary" onClick={checkBreaches} disabled={!!busy || !data?.assessed}>
            <RiSpyLine size={16} /> {busy === 'breach' ? 'Checking…' : 'Check for breaches'}
          </button>
        </div>
      </div>

      {error ? (
        <div className="vh-state"><RiErrorWarningLine size={26} /><b>{error}</b>
          <button type="button" className="btn btn-secondary btn-sm" onClick={load}>Try again</button></div>
      ) : !data ? (
        <div className="vh-summary vh-skel-box"><div className="vh-skel" /></div>
      ) : (
        <>
          <section className="vh-summary">
            <ScoreRing score={data.score} tone={g.tone} />
            <div className="vh-summary-main">
              <span className={`vh-grade vh-tone-${g.tone}`}>{g.label}</span>
              <p className="vh-summary-line">
                {data.assessed === 0 ? 'You have no saved passwords yet.'
                  : data.at_risk === 0 ? `All ${data.assessed} passwords look good.`
                  : <><b>{data.at_risk}</b> of {data.assessed} password{data.assessed === 1 ? '' : 's'} need attention.</>}
              </p>
              <div className="vh-stats">
                <span><i className="vh-dot vh-tone-success" />{counts.strong || 0} strong</span>
                <span><i className="vh-dot vh-tone-warning" />{counts.moderate || 0} moderate</span>
                <span><i className="vh-dot vh-tone-danger" />{counts.weak || 0} weak</span>
                {counts.empty > 0 && <span className="vh-muted">{counts.empty} without a password</span>}
              </div>
              <p className="vh-checked">
                <RiShieldCheckLine size={14} aria-hidden="true" />
                {neverChecked ? 'Breaches not checked yet. Run a check to include them in the score.'
                  : checkedAt ? `Breaches last checked ${formatRelative(checkedAt)}`
                  : 'Nothing to check yet.'}
              </p>
            </div>
          </section>

          {counts.unencrypted > 0 && (
            <div className="vh-banner">
              <RiLockLine size={18} aria-hidden="true" />
              <div>
                <b>{counts.unencrypted} password{counts.unencrypted === 1 ? ' is' : 's are'} stored without encryption.</b>
                <span>They were saved before encryption was turned on. Encrypting them changes nothing you see.</span>
              </div>
              <button type="button" className="btn btn-primary btn-sm" onClick={encryptLegacy} disabled={!!busy}>
                {busy === 'encrypt' ? 'Encrypting…' : 'Encrypt now'}
              </button>
            </div>
          )}

          <div className="vh-chips" role="tablist" aria-label="Filter by issue">
            <button type="button" role="tab" aria-selected={issue === 'all'} className={`vh-chip${issue === 'all' ? ' is-on' : ''}`} onClick={() => setIssue('all')}>
              All issues <span className="vh-chip-n">{data.at_risk}</span>
            </button>
            {ORDER.filter(k => counts[k] > 0 || issue === k).map(k => (
              <button key={k} type="button" role="tab" aria-selected={issue === k}
                className={`vh-chip vh-chip-${ISSUES[k].tone}${issue === k ? ' is-on' : ''}`} onClick={() => setIssue(k)}>
                {ISSUES[k].label} <span className="vh-chip-n">{counts[k] || 0}</span>
              </button>
            ))}
          </div>

          {issue !== 'all' && <p className="vh-tip">{ISSUES[issue].tip}</p>}

          {shown.length === 0 ? (
            <div className="vh-state">
              <span className="vh-state-icon"><RiShieldCheckLine size={26} /></span>
              <b>{issue === 'all' ? 'Nothing to fix' : `No ${ISSUES[issue].label.toLowerCase()} passwords`}</b>
              <p>{data.assessed ? 'Keep it up. Run a breach check now and then to stay ahead.' : 'Add a password and its health shows up here.'}</p>
              {issue !== 'all' && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setIssue('all')}>Show all issues</button>}
            </div>
          ) : (
            <ul className="vh-list">
              {shown.map(i => {
                const others = i.reuse_group ? (groupMembers[i.reuse_group] || []).filter(id => id !== i.id).map(id => nameById[id]) : [];
                return (
                  <li key={i.id} className="vh-row">
                    <span className={`vh-item-score vh-tone-${grade(i.score).tone}`} title="Score for this password">{i.score}</span>
                    <div className="vh-row-main">
                      <div className="vh-row-top">
                        <RiKeyLine size={15} className="vh-row-icon" aria-hidden="true" />
                        <b className="vh-row-name">{i.name || 'Untitled'}</b>
                        {(i.username || i.url) && <span className="vh-row-sub">{i.username || i.url}</span>}
                      </div>
                      <div className="vh-badges">
                        {i.issues.map(k => {
                          const I = ISSUES[k];
                          if (!I) return null;
                          const Icon = I.icon;
                          return (
                            <span key={k} className={`vh-badge vh-tone-${I.tone}`} title={I.tip}>
                              <Icon size={12} aria-hidden="true" />{I.label}
                              {k === 'breached' && i.breach_count > 0 ? ` (${Number(i.breach_count).toLocaleString()}×)` : ''}
                            </span>
                          );
                        })}
                      </div>
                      {others.length > 0 && <p className="vh-row-note">Same password as {others.slice(0, 3).join(', ')}{others.length > 3 ? ` and ${others.length - 3} more` : ''}</p>}
                    </div>
                    {i.issues.length === 1 && i.issues[0] === 'unencrypted' ? (
                      <button type="button" className="btn btn-secondary btn-sm" onClick={encryptLegacy} disabled={!!busy}>Encrypt</button>
                    ) : (
                      <button type="button" className="btn btn-secondary btn-sm vh-fix" onClick={() => navigate('/passwords', { state: { edit: i.id } })}>
                        Fix <RiArrowRightSLine size={15} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <p className="vh-foot">
            <RiHeartPulseLine size={14} aria-hidden="true" /> Each password starts at 100 and loses points per issue; the vault score is the average.
            Breach checks send only the first 5 characters of a hash, never the password.
          </p>
        </>
      )}
    </div>
  );
}
