import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import {
  RiTimerLine, RiAddLine, RiRefreshLine, RiCheckLine, RiCloseLine, RiInboxLine, RiSendPlaneLine,
  RiKeyLine, RiUserLine, RiErrorWarningLine, RiArrowRightUpLine, RiStopCircleLine, RiHistoryLine,
} from 'react-icons/ri';
import api from '../services/api';
import Toast, { useToast } from '../components/Toast';
import CloseButton from '../components/CloseButton';
import { useAuth } from '../context/AuthContext';
import { formatDateTime, formatRelative, parseServerDate } from '../utils/dateHelper';
import '../styles/access-requests.css';

// Temporary access: ask the owner of a password for access for a fixed time. Approval creates an
// ordinary share with an end time, so access stops by itself. Server: cred_360_function/accessRequests.js

const API = '/server/cred_360_function';
const API_PEOPLE = '/server/cred_360_people_function';

const DURATIONS = [
  { h: 1, label: '1 hour' }, { h: 4, label: '4 hours' }, { h: 8, label: '8 hours' },
  { h: 24, label: '1 day' }, { h: 72, label: '3 days' }, { h: 168, label: '7 days' },
];
const durationLabel = (h) => DURATIONS.find(d => d.h === Number(h))?.label || `${h} h`;
const levelLabel = (p) => (String(p).includes('edit') ? 'View & edit' : 'View only');

const STATE = {
  pending:   { label: 'Waiting',   tone: 'warning' },
  active:    { label: 'Active',    tone: 'success' },
  expired:   { label: 'Expired',   tone: 'neutral' },
  ended:     { label: 'Ended',     tone: 'neutral' },
  denied:    { label: 'Declined',  tone: 'danger' },
  cancelled: { label: 'Cancelled', tone: 'muted' },
};

const errMsg = (err, fallback) => err?.response?.data?.error || err?.response?.data?.message || fallback;

// "2h 15m left" for an access end time (UTC 'YYYY-MM-DD HH:mm:ss').
function timeLeft(until, nowMs) {
  const end = parseServerDate(until);
  if (!end) return '';
  const ms = end.getTime() - nowMs;
  if (ms <= 0) return 'ending now';
  const m = Math.floor(ms / 60000);
  if (m < 60) return `${m}m left`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m left`;
  return `${Math.floor(h / 24)} days left`;
}

function useNow(ms = 30000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

// ── shared modal shell ─────────────────────────────────────────────────────────
function Modal({ title, icon, onClose, busy, children, footer, onSubmit }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);
  return createPortal(
    <div className="modal-overlay ar-overlay" onClick={() => { if (!busy) onClose(); }}>
      <div className="modal ar-modal" role="dialog" aria-modal="true" aria-labelledby="ar-modal-title" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title ar-modal-title" id="ar-modal-title">
            <span className="ar-title-icon" aria-hidden="true">{icon}</span>{title}
          </h2>
          <CloseButton onClick={onClose} disabled={busy} />
        </div>
        <form onSubmit={(e) => { e.preventDefault(); onSubmit(); }} noValidate>
          <div className="modal-body ar-body">{children}</div>
          <div className="modal-footer ar-footer">{footer}</div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

const Chips = ({ value, onChange, options, name }) => (
  <div className="ar-chips" role="radiogroup" aria-label={name}>
    {options.map(o => (
      <button key={o.value} type="button" role="radio" aria-checked={String(value) === String(o.value)}
        className={`ar-chip${String(value) === String(o.value) ? ' is-on' : ''}`} onClick={() => onChange(o.value)}>
        {o.label}
      </button>
    ))}
  </div>
);
const DURATION_OPTS = DURATIONS.map(d => ({ value: d.h, label: d.label }));
const LEVEL_OPTS = [{ value: 'view', label: 'View only' }, { value: 'edit', label: 'View & edit' }];

// ── request form ───────────────────────────────────────────────────────────────
function RequestModal({ me, onClose, onDone }) {
  const [opts, setOpts] = useState({ loading: true, items: [], people: [] });
  const [mode, setMode] = useState('again');            // 'again' (a password I had) | 'person'
  const [form, setForm] = useState({ password_id: '', approver_id: '', item_name: '', duration_hours: 4, permissions: 'view', reason: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (v) => setForm(f => ({ ...f, [k]: v && v.target ? v.target.value : v }));

  useEffect(() => {
    let alive = true;
    Promise.all([
      api.get(`${API}/api/access-requests/options`, { fresh: true }).catch(() => ({ data: { data: { items: [] } } })),
      api.get(`${API_PEOPLE}/api/users`).catch(() => ({ data: { data: [] } })),
    ]).then(([o, u]) => {
      if (!alive) return;
      const items = o.data?.data?.items || [];
      const people = (u.data?.data || [])
        .filter(p => String(p.ROWID) !== String(me?.user_id) && p.status !== 'DISABLED')
        .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email));
      setOpts({ loading: false, items, people });
      if (!items.length) setMode('person');
    });
    return () => { alive = false; };
  }, [me]);

  const submit = async () => {
    setError('');
    const body = { duration_hours: form.duration_hours, permissions: form.permissions, reason: form.reason.trim() };
    if (mode === 'again') {
      if (!form.password_id) return setError('Choose the password you need again.');
      body.password_id = form.password_id;
    } else {
      if (!form.approver_id) return setError('Choose who to ask.');
      if (form.item_name.trim().length < 2) return setError('Describe what you need access to.');
      body.approver_id = form.approver_id;
      body.item_name = form.item_name.trim();
    }
    if (body.reason.length < 3) return setError('Say briefly why you need access.');
    setBusy(true);
    try {
      await api.post(`${API}/api/access-requests`, body);
      onDone('Request sent. You will be notified when it is answered.');
    } catch (e) {
      setError(errMsg(e, 'Could not send the request.'));
      setBusy(false);
    }
  };

  return (
    <Modal title="Request temporary access" icon={<RiTimerLine size={16} />} onClose={onClose} busy={busy} onSubmit={submit}
      footer={<>
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={busy || opts.loading}>{busy ? 'Sending…' : 'Send request'}</button>
      </>}>
      {error && <div className="ar-alert" role="alert"><RiErrorWarningLine size={16} /> <span>{error}</span></div>}

      <div className="ar-seg" role="tablist" aria-label="What to request">
        <button type="button" role="tab" aria-selected={mode === 'again'} className={`ar-seg-btn${mode === 'again' ? ' is-on' : ''}`}
          onClick={() => setMode('again')} disabled={!opts.items.length}>
          <RiHistoryLine size={15} /> A password I had before
        </button>
        <button type="button" role="tab" aria-selected={mode === 'person'} className={`ar-seg-btn${mode === 'person' ? ' is-on' : ''}`} onClick={() => setMode('person')}>
          <RiUserLine size={15} /> Ask a person
        </button>
      </div>

      {opts.loading ? <div className="ar-skel" aria-label="Loading" /> : mode === 'again' ? (
        <div className="ar-field">
          <span className="form-label">Password</span>
          <div className="ar-pick">
            {opts.items.map(i => (
              <label key={i.password_id} className={`ar-pick-row${form.password_id === i.password_id ? ' is-on' : ''}`}>
                <input type="radio" name="pw" value={i.password_id} checked={form.password_id === i.password_id} onChange={set('password_id')} />
                <RiKeyLine size={16} className="ar-pick-icon" />
                <span className="ar-pick-main"><b>{i.name}</b><small>Owner: {i.owner_name}</small></span>
                <span className={`ar-badge ar-tone-${i.access === 'temporary' ? 'success' : 'neutral'}`}>{i.access === 'temporary' ? 'Active – extend' : 'Expired'}</span>
              </label>
            ))}
          </div>
          <small className="ar-hint">Only passwords that were shared with you before are listed. The request goes to their owner.</small>
        </div>
      ) : (
        <>
          <label className="ar-field">
            <span className="form-label">Ask</span>
            <select className="form-input" value={form.approver_id} onChange={set('approver_id')}>
              <option value="">Choose a person…</option>
              {opts.people.map(p => <option key={p.ROWID} value={p.ROWID}>{p.name || p.email}{p.name ? ` (${p.email})` : ''}</option>)}
            </select>
            <small className="ar-hint">Ask the person who owns the password. They choose which one to share when approving.</small>
          </label>
          <label className="ar-field">
            <span className="form-label">What do you need?</span>
            <input className="form-input" maxLength={200} placeholder="e.g. AWS staging console login" value={form.item_name} onChange={set('item_name')} />
          </label>
        </>
      )}

      <div className="ar-field">
        <span className="form-label">For how long?</span>
        <Chips name="Duration" value={form.duration_hours} onChange={set('duration_hours')} options={DURATION_OPTS} />
      </div>
      <div className="ar-field">
        <span className="form-label">Access</span>
        <Chips name="Access level" value={form.permissions} onChange={set('permissions')} options={LEVEL_OPTS} />
      </div>
      <label className="ar-field">
        <span className="form-label">Why do you need it?</span>
        <textarea className="form-input ar-textarea" maxLength={255} rows={3} placeholder="e.g. Deploying the hotfix for ticket #482" value={form.reason} onChange={set('reason')} />
        <small className="ar-hint ar-count">{form.reason.length}/255</small>
      </label>
    </Modal>
  );
}

// ── approve / decline ──────────────────────────────────────────────────────────
function ApproveModal({ request, me, onClose, onDone }) {
  const needsPick = !request.password_id;
  const [mine, setMine] = useState({ loading: needsPick, list: [] });
  const [form, setForm] = useState({
    password_id: '', duration_hours: Number(request.duration_hours) || 4,
    permissions: String(request.permissions).includes('edit') ? 'edit' : 'view', note: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (v) => setForm(f => ({ ...f, [k]: v && v.target ? v.target.value : v }));

  useEffect(() => {
    if (!needsPick) return undefined;
    let alive = true;
    api.get(`${API}/api/passwords`).then(r => {
      if (!alive) return;
      const list = (r.data?.data || [])
        .filter(p => String(p.owner_id) === String(me?.user_id) && !(p.is_active === false || p.is_active === 'false'))
        .sort((a, b) => a.name.localeCompare(b.name));
      setMine({ loading: false, list });
    }).catch(() => alive && setMine({ loading: false, list: [] }));
    return () => { alive = false; };
  }, [needsPick, me]);

  const submit = async () => {
    setError('');
    if (needsPick && !form.password_id) return setError('Choose which of your passwords to share.');
    setBusy(true);
    try {
      await api.post(`${API}/api/access-requests/${request.ROWID}/approve`, {
        ...(needsPick ? { password_id: form.password_id } : {}),
        duration_hours: form.duration_hours, permissions: form.permissions, note: form.note.trim(),
      });
      onDone(`Access granted to ${request.requester_name} for ${durationLabel(form.duration_hours)}.`);
    } catch (e) {
      setError(errMsg(e, 'Could not approve the request.'));
      setBusy(false);
    }
  };

  return (
    <Modal title="Approve temporary access" icon={<RiCheckLine size={16} />} onClose={onClose} busy={busy} onSubmit={submit}
      footer={<>
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={busy || mine.loading}>{busy ? 'Granting…' : 'Grant access'}</button>
      </>}>
      {error && <div className="ar-alert" role="alert"><RiErrorWarningLine size={16} /> <span>{error}</span></div>}
      <div className="ar-summary">
        <b>{request.requester_name}</b> asks for <b>{request.item_name}</b>
        <p>“{request.reason}”</p>
      </div>
      {needsPick && (
        <label className="ar-field">
          <span className="form-label">Share which password?</span>
          {mine.loading ? <div className="ar-skel ar-skel-sm" /> : (
            <select className="form-input" value={form.password_id} onChange={set('password_id')}>
              <option value="">Choose one of your passwords…</option>
              {mine.list.map(p => <option key={p.ROWID} value={p.ROWID}>{p.name}{p.username ? ` – ${p.username}` : ''}</option>)}
            </select>
          )}
          {!mine.loading && !mine.list.length && <small className="ar-hint">You have no active passwords to share. Decline the request instead.</small>}
        </label>
      )}
      <div className="ar-field">
        <span className="form-label">For how long?</span>
        <Chips name="Duration" value={form.duration_hours} onChange={set('duration_hours')} options={DURATION_OPTS} />
      </div>
      <div className="ar-field">
        <span className="form-label">Access</span>
        <Chips name="Access level" value={form.permissions} onChange={set('permissions')} options={LEVEL_OPTS} />
      </div>
      <label className="ar-field">
        <span className="form-label">Note <span className="ar-optional">(optional)</span></span>
        <input className="form-input" maxLength={255} placeholder="e.g. Please end it when you are done" value={form.note} onChange={set('note')} />
      </label>
      <small className="ar-hint">Access ends automatically. You can end it earlier from this page or from Share Manager.</small>
    </Modal>
  );
}

function DeclineModal({ request, onClose, onDone }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    setBusy(true); setError('');
    try {
      await api.post(`${API}/api/access-requests/${request.ROWID}/deny`, { note: note.trim() });
      onDone('Request declined.');
    } catch (e) { setError(errMsg(e, 'Could not decline the request.')); setBusy(false); }
  };
  return (
    <Modal title="Decline request" icon={<RiCloseLine size={16} />} onClose={onClose} busy={busy} onSubmit={submit}
      footer={<>
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="submit" className="btn btn-danger" disabled={busy}>{busy ? 'Declining…' : 'Decline'}</button>
      </>}>
      {error && <div className="ar-alert" role="alert"><RiErrorWarningLine size={16} /> <span>{error}</span></div>}
      <div className="ar-summary"><b>{request.requester_name}</b> asked for <b>{request.item_name}</b></div>
      <label className="ar-field">
        <span className="form-label">Reason <span className="ar-optional">(optional, shown to {request.requester_name})</span></span>
        <input className="form-input" maxLength={255} placeholder="e.g. Use the staging account instead" value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
      </label>
    </Modal>
  );
}

// ── one request ────────────────────────────────────────────────────────────────
function RequestCard({ r, box, now, onApprove, onDecline, onAction, busy }) {
  const st = STATE[r.state] || STATE.pending;
  const other = box === 'incoming' ? r.requester_name : r.approver_name;
  return (
    <li className={`ar-card ar-card-${r.state}`}>
      <div className="ar-card-icon" aria-hidden="true"><RiKeyLine size={18} /></div>
      <div className="ar-card-main">
        <div className="ar-card-top">
          <span className="ar-card-title">{r.item_name || 'Password'}</span>
          <span className={`ar-badge ar-badge-dot ar-tone-${st.tone}`}>{st.label}</span>
        </div>
        <div className="ar-card-meta">
          <span>{box === 'incoming' ? 'From' : 'Asked'} <b>{other}</b></span>
          <span>·</span><span>{levelLabel(r.permissions)}</span>
          <span>·</span><span>{durationLabel(r.duration_hours)}</span>
          <span>·</span><span title={formatDateTime(r.created_time)}>{formatRelative(r.created_time)}</span>
        </div>
        {r.reason && <p className="ar-card-reason">“{r.reason}”</p>}
        {r.state === 'active' && (
          <p className="ar-card-until"><RiTimerLine size={14} /> {timeLeft(r.access_until, now)} · until {formatDateTime(r.access_until)}</p>
        )}
        {r.decision_note && (r.state !== 'pending') && <p className="ar-card-note">{box === 'incoming' ? 'Your note' : `${r.approver_name}`}: {r.decision_note}</p>}
      </div>
      <div className="ar-card-actions">
        {box === 'incoming' && r.state === 'pending' && <>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onDecline(r)} disabled={busy}>Decline</button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onApprove(r)} disabled={busy}><RiCheckLine size={15} /> Approve</button>
        </>}
        {box === 'outgoing' && r.state === 'pending' && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onAction(r, 'cancel')} disabled={busy}>Cancel request</button>
        )}
        {r.state === 'active' && <>
          {box === 'outgoing' && r.password_id && (
            <Link className="btn btn-secondary btn-sm" to={`/passwords?highlight=${r.password_id}`}><RiArrowRightUpLine size={15} /> Open</Link>
          )}
          <button type="button" className="btn btn-secondary btn-sm ar-end" onClick={() => onAction(r, 'end')} disabled={busy}>
            <RiStopCircleLine size={15} /> {box === 'outgoing' ? "I'm done" : 'End access'}
          </button>
        </>}
      </div>
    </li>
  );
}

// ── page ───────────────────────────────────────────────────────────────────────
export default function AccessRequests() {
  const { user } = useAuth();
  const { toasts, removeToast, toast } = useToast();
  const [box, setBox] = useState('incoming');
  const [state, setState] = useState({ loading: true, error: '', incoming: [], outgoing: [] });
  const [reload, setReload] = useState(0);
  const [modal, setModal] = useState(null);       // { kind: 'request' | 'approve' | 'decline', request }
  const [busyId, setBusyId] = useState(null);
  const now = useNow();

  useEffect(() => {
    let alive = true;
    setState(s => ({ ...s, loading: true, error: '' }));
    Promise.all([
      api.get(`${API}/api/access-requests?box=incoming`, { fresh: reload > 0 }),
      api.get(`${API}/api/access-requests?box=outgoing`, { fresh: reload > 0 }),
    ]).then(([inc, out]) => {
      if (!alive) return;
      setState({ loading: false, error: '', incoming: inc.data?.data || [], outgoing: out.data?.data || [] });
    }).catch(e => alive && setState(s => ({ ...s, loading: false, error: errMsg(e, 'Could not load access requests.') })));
    return () => { alive = false; };
  }, [reload]);

  const refresh = useCallback(() => setReload(n => n + 1), []);
  const done = useCallback((msg) => { setModal(null); toast.success(msg); refresh(); }, [toast, refresh]);

  const act = async (r, action) => {
    if (action === 'end' && !window.confirm(`End access to "${r.item_name}" now?`)) return;
    setBusyId(r.ROWID);
    try {
      await api.post(`${API}/api/access-requests/${r.ROWID}/${action}`);
      toast.success(action === 'end' ? 'Access ended.' : 'Request cancelled.');
      refresh();
    } catch (e) {
      toast.error(errMsg(e, 'That did not work.'));
    } finally { setBusyId(null); }
  };

  const list = state[box];
  const pendingIn = useMemo(() => state.incoming.filter(r => r.state === 'pending').length, [state.incoming]);
  const activeOut = useMemo(() => state.outgoing.filter(r => r.state === 'active').length, [state.outgoing]);
  const groups = useMemo(() => {
    const open = list.filter(r => r.state === 'pending' || r.state === 'active');
    const past = list.filter(r => r.state !== 'pending' && r.state !== 'active');
    return { open, past };
  }, [list]);

  const card = (r) => (
    <RequestCard key={r.ROWID} r={r} box={box} now={now} busy={busyId === r.ROWID}
      onApprove={(req) => setModal({ kind: 'approve', request: req })}
      onDecline={(req) => setModal({ kind: 'decline', request: req })}
      onAction={act} />
  );

  return (
    <div className="ar-page">
      <Toast toasts={toasts} removeToast={removeToast} />

      <div className="ar-header">
        <div>
          <h1 className="page-title">Temporary access</h1>
          <p className="page-subtitle">Ask for a password for a few hours or days. Access ends by itself.</p>
        </div>
        <div className="ar-header-actions">
          <button type="button" className="btn btn-secondary ar-icon-btn" onClick={refresh} aria-label="Refresh" title="Refresh" disabled={state.loading}>
            <RiRefreshLine size={16} className={state.loading ? 'ar-spin' : ''} />
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setModal({ kind: 'request' })}>
            <RiAddLine size={16} /> Request access
          </button>
        </div>
      </div>

      <div className="ar-tabs" role="tablist" aria-label="Requests">
        <button type="button" role="tab" aria-selected={box === 'incoming'} className={`ar-tab${box === 'incoming' ? ' is-active' : ''}`} onClick={() => setBox('incoming')}>
          <RiInboxLine size={15} /> Requests to me {pendingIn > 0 && <span className="ar-count-pill">{pendingIn}</span>}
        </button>
        <button type="button" role="tab" aria-selected={box === 'outgoing'} className={`ar-tab${box === 'outgoing' ? ' is-active' : ''}`} onClick={() => setBox('outgoing')}>
          <RiSendPlaneLine size={15} /> My requests {activeOut > 0 && <span className="ar-count-pill ar-count-ok">{activeOut} active</span>}
        </button>
      </div>

      {state.error ? (
        <div className="ar-state"><RiErrorWarningLine size={26} /><b>{state.error}</b>
          <button type="button" className="btn btn-secondary btn-sm" onClick={refresh}>Try again</button></div>
      ) : state.loading && !list.length ? (
        <ul className="ar-list">{[0, 1, 2].map(i => <li key={i} className="ar-card ar-card-skel"><div className="ar-skel" /></li>)}</ul>
      ) : !list.length ? (
        <div className="ar-state">
          <span className="ar-state-icon"><RiTimerLine size={26} /></span>
          <b>{box === 'incoming' ? 'No requests for your passwords' : 'You have not asked for access yet'}</b>
          <p>{box === 'incoming'
            ? 'When someone needs one of your passwords for a while, their request shows up here.'
            : 'Need a password for a task? Ask its owner for temporary access.'}</p>
          {box === 'outgoing' && <button type="button" className="btn btn-primary btn-sm" onClick={() => setModal({ kind: 'request' })}><RiAddLine size={15} /> Request access</button>}
        </div>
      ) : (
        <>
          {groups.open.length > 0 && <>
            <h2 className="ar-group-title">Open</h2>
            <ul className="ar-list">{groups.open.map(card)}</ul>
          </>}
          {groups.past.length > 0 && <>
            <h2 className="ar-group-title">History</h2>
            <ul className="ar-list ar-list-past">{groups.past.map(card)}</ul>
          </>}
        </>
      )}

      {modal?.kind === 'request' && <RequestModal me={user} onClose={() => setModal(null)} onDone={(m) => { setBox('outgoing'); done(m); }} />}
      {modal?.kind === 'approve' && <ApproveModal request={modal.request} me={user} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === 'decline' && <DeclineModal request={modal.request} onClose={() => setModal(null)} onDone={done} />}
    </div>
  );
}
