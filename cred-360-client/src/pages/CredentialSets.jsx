import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  RiStackLine, RiAddLine, RiRefreshLine, RiSearchLine, RiDraggable, RiDeleteBinLine, RiArrowUpLine, RiArrowDownLine,
  RiText, RiLockPasswordLine, RiLinksLine, RiStickyNoteLine, RiHeading, RiEyeLine, RiEyeOffLine, RiFileCopyLine,
  RiCheckLine, RiShareLine, RiEditLine, RiUserLine, RiTeamLine, RiErrorWarningLine, RiShieldKeyholeLine, RiLoader4Line,
  RiCodeSSlashLine, RiDatabase2Line, RiServerLine, RiKey2Line, RiFileList3Line, RiMagicLine,
} from 'react-icons/ri';
import api from '../services/api';
import Toast, { useToast } from '../components/Toast';
import CloseButton from '../components/CloseButton';
import { useAuth } from '../context/AuthContext';
import { generatePassword, AUTO_HIDE_MS } from '../utils/secrets';
import { formatDate, formatRelative } from '../utils/dateHelper';
import '../styles/credential-sets.css';

// Credential sets: several related values in one item (API keys, database logins, servers...).
// Server: cred_360_function/credentialSets.js. Secret fields come back masked and are revealed one
// at a time on click (audited for people the set is shared with), then hidden again.

const API = '/server/cred_360_function';
const API_PEOPLE = '/server/cred_360_people_function';

const FIELD_TYPES = {
  label:  { name: 'Section label', icon: RiHeading,          hint: 'A heading to group the fields below it' },
  text:   { name: 'Text',          icon: RiText,             hint: 'Client ID, username, region…' },
  secret: { name: 'Secret',        icon: RiLockPasswordLine, hint: 'API key, password, token: hidden until revealed' },
  url:    { name: 'URL',           icon: RiLinksLine,        hint: 'Endpoint, console or docs link' },
  note:   { name: 'Note',          icon: RiStickyNoteLine,   hint: 'Longer text, multi-line' },
};
const TYPE_ORDER = ['text', 'secret', 'url', 'note', 'label'];

const f = (type, label, value = '') => ({ type, label, value: type === 'label' ? undefined : value });
const TEMPLATES = [
  { key: 'api', name: 'API credentials', icon: RiCodeSSlashLine, fields: [f('url', 'Base URL'), f('text', 'Client ID'), f('secret', 'Client secret'), f('secret', 'API key'), f('note', 'Notes')] },
  { key: 'db', name: 'Database', icon: RiDatabase2Line, fields: [f('text', 'Host'), f('text', 'Port'), f('text', 'Database'), f('text', 'Username'), f('secret', 'Password'), f('secret', 'Connection string')] },
  { key: 'server', name: 'Server / SSH', icon: RiServerLine, fields: [f('text', 'Hostname / IP'), f('text', 'Username'), f('secret', 'Password'), f('secret', 'Private key'), f('note', 'Notes')] },
  { key: 'oauth', name: 'OAuth app', icon: RiKey2Line, fields: [f('url', 'Authorize URL'), f('url', 'Token URL'), f('text', 'Client ID'), f('secret', 'Client secret'), f('url', 'Redirect URI'), f('text', 'Scopes')] },
  { key: 'envs', name: 'Prod + staging', icon: RiFileList3Line, fields: [f('label', 'Production'), f('url', 'URL'), f('secret', 'API key'), f('label', 'Staging'), f('url', 'URL'), f('secret', 'API key')] },
  { key: 'blank', name: 'Blank', icon: RiAddLine, fields: [f('text', 'Name')] },
];

let tmpSeq = 0;
const tmpId = () => `tmp${Date.now().toString(36)}${(tmpSeq++).toString(36)}`;
const errMsg = (e, fb) => e?.response?.data?.error || e?.response?.data?.message || fb;
const isHttp = (v) => /^https?:\/\//i.test(String(v || ''));

async function copyText(text) {
  await navigator.clipboard.writeText(String(text ?? ''));
}
function clearClipboardLater(value) {
  setTimeout(async () => {
    try { if ((await navigator.clipboard.readText()) === value) await navigator.clipboard.writeText(''); } catch { /* not allowed */ }
  }, AUTO_HIDE_MS);
}

// ── secret value in the viewer ────────────────────────────────────────────────
function SecretValue({ setId, field, onError }) {
  const [value, setValue] = useState(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; clearTimeout(timer.current); }, []);
  const fetchIt = async (purpose) => (await api.post(`${API}/api/credential-sets/${setId}/fields/${field.id}/reveal`, { purpose })).data.value;

  const toggle = async () => {
    if (value !== null) { setValue(null); return; }
    setBusy(true);
    try {
      const v = await fetchIt('view');
      if (!alive.current) return;
      setValue(v);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => alive.current && setValue(null), AUTO_HIDE_MS);
    } catch (e) { onError(errMsg(e, 'Could not reveal')); } finally { if (alive.current) setBusy(false); }
  };
  const copy = async () => {
    setBusy(true);
    try {
      const v = await fetchIt('copy');
      await copyText(v);
      clearClipboardLater(v);
      if (!alive.current) return;
      setCopied(true);
      setTimeout(() => alive.current && setCopied(false), 1400);
    } catch (e) { onError(errMsg(e, 'Could not copy')); } finally { if (alive.current) setBusy(false); }
  };
  if (!field.has_value) return <span className="cs-empty">Not set</span>;
  return (
    <span className="cs-val-row">
      <code className={`cs-secret${value !== null ? ' is-shown' : ''}`}>{value !== null ? value : '••••••••••••'}</code>
      <button type="button" className="cs-mini" onClick={toggle} disabled={busy} title={value !== null ? 'Hide' : 'Show'} aria-label={value !== null ? `Hide ${field.label}` : `Show ${field.label}`}>
        {busy ? <RiLoader4Line className="cs-spin" /> : value !== null ? <RiEyeOffLine /> : <RiEyeLine />}
      </button>
      <button type="button" className="cs-mini" onClick={copy} disabled={busy} title="Copy" aria-label={`Copy ${field.label}`}>
        {copied ? <RiCheckLine /> : <RiFileCopyLine />}
      </button>
    </span>
  );
}

function PlainValue({ field, onError }) {
  const [copied, setCopied] = useState(false);
  if (!field.value) return <span className="cs-empty">Not set</span>;
  const copy = async () => {
    try { await copyText(field.value); setCopied(true); setTimeout(() => setCopied(false), 1400); } catch { onError('Could not copy'); }
  };
  return (
    <span className="cs-val-row">
      {field.type === 'url' && isHttp(field.value)
        ? <a className="cs-link" href={field.value} target="_blank" rel="noreferrer noopener">{field.value}</a>
        : field.type === 'note' ? <span className="cs-note">{field.value}</span> : <span className="cs-text">{field.value}</span>}
      <button type="button" className="cs-mini" onClick={copy} title="Copy" aria-label={`Copy ${field.label}`}>{copied ? <RiCheckLine /> : <RiFileCopyLine />}</button>
    </span>
  );
}

// ── modal shell ──────────────────────────────────────────────────────────────
function Modal({ title, icon, onClose, children, footer, wide, busy }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, busy]);
  return (
    <div className="modal-overlay cs-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className={`modal cs-modal${wide ? ' cs-modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-header">
          <h2 className="modal-title cs-modal-title">{icon}{title}</h2>
          <CloseButton onClick={onClose} disabled={busy} />
        </div>
        <div className="modal-body cs-modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

// ── viewer ───────────────────────────────────────────────────────────────────
function Viewer({ id, onClose, onEdit, onShare, onDelete, toast }) {
  const [state, setState] = useState({ loading: true, data: null, error: '' });
  useEffect(() => {
    let live = true;
    api.get(`${API}/api/credential-sets/${id}`, { fresh: true })
      .then(r => live && setState({ loading: false, data: r.data.data, error: '' }))
      .catch(e => live && setState({ loading: false, data: null, error: errMsg(e, 'Could not open this set') }));
    return () => { live = false; };
  }, [id]);
  const d = state.data;
  const canEdit = d && (d.is_owner || (d.permissions || []).includes('edit'));
  return (
    <Modal title={d?.name || 'Credential set'} icon={<span className="cs-title-icon"><RiStackLine size={16} /></span>} onClose={onClose} wide
      footer={d && (
        <>
          {d.is_owner && <button type="button" className="btn btn-secondary cs-danger-hover" onClick={() => onDelete(d)}><RiDeleteBinLine size={15} /> Delete</button>}
          <span className="cs-spacer" />
          {d.is_owner && <button type="button" className="btn btn-secondary" onClick={() => onShare(d)}><RiShareLine size={15} /> Share</button>}
          {canEdit && <button type="button" className="btn btn-primary" onClick={() => onEdit(d)}><RiEditLine size={15} /> Edit</button>}
        </>
      )}>
      {state.loading ? <div className="cs-skel" /> : state.error ? (
        <p className="cs-alert"><RiErrorWarningLine size={16} /> {state.error}</p>
      ) : (
        <div className="cs-view">
          <p className="cs-view-meta">
            {d.description && <span className="cs-view-desc">{d.description}</span>}
            <span>{d.is_owner ? 'Yours' : `Owner: ${d.owner_name}`} · updated {formatRelative(d.updated_time)} by {d.updated_by_name}</span>
            {!d.is_owner && <span className="cs-perm-pill">{(d.permissions || []).includes('edit') ? 'Can view & edit' : 'View only'}</span>}
          </p>
          <dl className="cs-fields">
            {d.fields.map(fl => (fl.type === 'label' ? (
              <div key={fl.id} className="cs-section"><span>{fl.label}</span></div>
            ) : (
              <div key={fl.id} className="cs-field-row">
                <dt>{React.createElement(FIELD_TYPES[fl.type].icon, { size: 14, 'aria-hidden': true })}{fl.label}</dt>
                <dd>{fl.type === 'secret'
                  ? <SecretValue setId={d.ROWID} field={fl} onError={toast.error} />
                  : <PlainValue field={fl} onError={toast.error} />}</dd>
              </div>
            )))}
          </dl>
        </div>
      )}
    </Modal>
  );
}

// ── editor with drag & drop ───────────────────────────────────────────────────
function FieldRow({ field, index, count, onChange, onRemove, onMove, dnd }) {
  const [show, setShow] = useState(false);
  const T = FIELD_TYPES[field.type];
  const Icon = T.icon;
  const keepSecret = field.type === 'secret' && field.value === null;
  return (
    <li
      className={`cs-frow cs-frow-${field.type}${dnd.over === index ? ` is-over-${dnd.pos}` : ''}${dnd.dragging === index ? ' is-dragging' : ''}`}
      onDragOver={(e) => dnd.onOver(e, index)}
      onDrop={(e) => dnd.onDrop(e, index)}
    >
      <span className="cs-handle" draggable onDragStart={(e) => dnd.onStart(e, index)} onDragEnd={dnd.onEnd}
        title="Drag to reorder" aria-hidden="true"><RiDraggable size={18} /></span>
      <span className="cs-ftype" title={T.name}><Icon size={15} aria-hidden="true" /></span>
      <div className="cs-finputs">
        <input className="form-input cs-flabel" value={field.label} maxLength={60}
          placeholder={field.type === 'label' ? 'Section name (e.g. Production)' : 'Field name'}
          aria-label={field.type === 'label' ? 'Section name' : `Name of field ${index + 1}`}
          onChange={e => onChange({ ...field, label: e.target.value })} />
        {field.type === 'label' ? null : field.type === 'note' ? (
          <textarea className="form-input cs-fvalue" rows={3} value={field.value || ''} maxLength={4000} placeholder="Value"
            aria-label={`${field.label || 'Field'} value`} onChange={e => onChange({ ...field, value: e.target.value })} />
        ) : field.type === 'secret' ? (
          <div className="cs-secret-input">
            <input className="form-input cs-fvalue" type={show ? 'text' : 'password'} autoComplete="new-password"
              value={keepSecret ? '' : field.value || ''} maxLength={4000}
              placeholder={keepSecret ? (field.has_value ? 'Unchanged. Type to replace' : 'Not set') : 'Secret value'}
              aria-label={`${field.label || 'Secret'} value`} onChange={e => onChange({ ...field, value: e.target.value })} />
            <button type="button" className="cs-mini" onClick={() => setShow(s => !s)} aria-label={show ? 'Hide' : 'Show'} title={show ? 'Hide' : 'Show'}>{show ? <RiEyeOffLine /> : <RiEyeLine />}</button>
            <button type="button" className="cs-mini" onClick={() => { onChange({ ...field, value: generatePassword(24) }); setShow(true); }} aria-label="Generate a strong value" title="Generate"><RiMagicLine /></button>
          </div>
        ) : (
          <input className="form-input cs-fvalue" value={field.value || ''} maxLength={1000} type={field.type === 'url' ? 'url' : 'text'}
            placeholder={field.type === 'url' ? 'https://…' : 'Value'} aria-label={`${field.label || 'Field'} value`}
            onChange={e => onChange({ ...field, value: e.target.value })} />
        )}
      </div>
      <div className="cs-factions">
        <button type="button" className="cs-mini" onClick={() => onMove(index, -1)} disabled={index === 0} aria-label="Move up" title="Move up"><RiArrowUpLine /></button>
        <button type="button" className="cs-mini" onClick={() => onMove(index, 1)} disabled={index === count - 1} aria-label="Move down" title="Move down"><RiArrowDownLine /></button>
        <button type="button" className="cs-mini cs-mini-danger" onClick={() => onRemove(index)} aria-label="Remove field" title="Remove"><RiDeleteBinLine /></button>
      </div>
    </li>
  );
}

function Editor({ initial, onClose, onSaved, toast }) {
  const editing = !!initial?.ROWID;
  const [name, setName] = useState(initial?.name || '');
  const [description, setDescription] = useState(initial?.description || '');
  const [fields, setFields] = useState(() => (initial?.fields || []).map(x => ({ ...x, _k: x.id || tmpId() })));
  const [picked, setPicked] = useState(editing);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(null);   // index of a row being dragged
  const [over, setOver] = useState(null);
  const [pos, setPos] = useState('before');
  const listRef = useRef(null);

  const applyTemplate = (t) => {
    setFields(t.fields.map(x => ({ ...x, _k: tmpId() })));
    if (!name && t.key !== 'blank') setName(t.name);
    setPicked(true);
  };
  const add = (type, at = fields.length) => {
    const nf = { type, label: type === 'label' ? '' : FIELD_TYPES[type].name, value: type === 'label' ? undefined : '', _k: tmpId() };
    setFields(fs => [...fs.slice(0, at), nf, ...fs.slice(at)]);
    setTimeout(() => listRef.current?.querySelectorAll('.cs-flabel')[at]?.focus(), 30);
  };
  const change = (i, nf) => setFields(fs => fs.map((x, k) => (k === i ? nf : x)));
  const remove = (i) => setFields(fs => fs.filter((_, k) => k !== i));
  const move = (i, d) => setFields(fs => {
    const j = i + d;
    if (j < 0 || j >= fs.length) return fs;
    const out = [...fs];
    [out[i], out[j]] = [out[j], out[i]];
    return out;
  });

  // HTML5 drag and drop: rows reorder; palette chips insert a new field where they are dropped.
  const dnd = {
    dragging, over, pos,
    onStart: (e, i) => { setDragging(i); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/cs-row', String(i)); },
    onEnd: () => { setDragging(null); setOver(null); },
    onOver: (e, i) => {
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      setOver(i);
      setPos(e.clientY - r.top < r.height / 2 ? 'before' : 'after');
    },
    onDrop: (e, i) => {
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      let to = e.clientY - r.top < r.height / 2 ? i : i + 1;
      const newType = e.dataTransfer.getData('text/cs-type');
      if (newType && FIELD_TYPES[newType]) add(newType, to);
      else {
        const from = parseInt(e.dataTransfer.getData('text/cs-row'), 10);
        if (Number.isInteger(from) && from !== to && from + 1 !== to) {
          setFields(fs => {
            const out = [...fs];
            const [m] = out.splice(from, 1);
            if (from < to) to -= 1;
            out.splice(to, 0, m);
            return out;
          });
        }
      }
      setDragging(null); setOver(null);
    },
  };
  const onListDrop = (e) => {
    if (e.target !== e.currentTarget) return;
    e.preventDefault();
    const newType = e.dataTransfer.getData('text/cs-type');
    if (newType && FIELD_TYPES[newType]) add(newType);
    setOver(null);
  };

  const save = async (e) => {
    e.preventDefault();
    setError('');
    if (!name.trim()) return setError('Give the set a name.');
    if (!fields.length) return setError('Add at least one field.');
    if (fields.some(x => !String(x.label || '').trim())) return setError('Every field and section needs a name.');
    const body = {
      name: name.trim(), description: description.trim(),
      // A stored secret left empty keeps its value (to drop it, remove the field).
      fields: fields.map(({ _k, has_value, ...x }) => ({ // eslint-disable-line no-unused-vars
        ...x, id: x.id || undefined, value: x.type === 'secret' && has_value && !x.value ? null : x.value,
      })),
    };
    setBusy(true);
    try {
      if (editing) await api.put(`${API}/api/credential-sets/${initial.ROWID}`, body);
      else await api.post(`${API}/api/credential-sets`, body);
      onSaved(editing ? 'Credential set updated' : 'Credential set created');
    } catch (err) { setError(errMsg(err, 'Could not save')); } finally { setBusy(false); }
  };

  return (
    <Modal title={editing ? `Edit “${initial.name}”` : 'New credential set'} icon={<span className="cs-title-icon"><RiStackLine size={16} /></span>}
      onClose={onClose} wide busy={busy}
      footer={picked && (
        <>
          <span className="cs-hint">{fields.filter(x => x.type !== 'label').length} field(s) · everything is encrypted</span>
          <span className="cs-spacer" />
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" form="cs-editor" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : editing ? 'Save changes' : 'Create set'}</button>
        </>
      )}>
      {!picked ? (
        <div className="cs-templates">
          <p className="cs-hint">Start from a template, then add, remove or drag fields as you like.</p>
          <div className="cs-template-grid">
            {TEMPLATES.map(t => (
              <button key={t.key} type="button" className="cs-template" onClick={() => applyTemplate(t)}>
                <span className="cs-template-icon">{React.createElement(t.icon, { size: 20 })}</span>
                <b>{t.name}</b>
                <small>{t.key === 'blank' ? 'Build it yourself' : t.fields.filter(x => x.type !== 'label').map(x => x.label).join(', ')}</small>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <form id="cs-editor" className="cs-editor" onSubmit={save}>
          {error && <p className="cs-alert" role="alert"><RiErrorWarningLine size={16} /> {error}</p>}
          <div className="cs-meta-grid">
            <label className="cs-lbl">Name
              <input className="form-input" value={name} onChange={e => setName(e.target.value)} maxLength={200} placeholder="e.g. Stripe API (production)" autoFocus={!editing} />
            </label>
            <label className="cs-lbl"><span>Description <span className="cs-opt">(optional)</span></span>
              <input className="form-input" value={description} onChange={e => setDescription(e.target.value)} maxLength={255} placeholder="What these credentials are for" />
            </label>
          </div>

          <div className="cs-builder">
            <aside className="cs-palette" aria-label="Field types">
              <span className="cs-palette-title">Drag or click to add</span>
              {TYPE_ORDER.map(type => {
                const T = FIELD_TYPES[type];
                return (
                  <button key={type} type="button" className="cs-chip" draggable title={T.hint}
                    onDragStart={(e) => { e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/cs-type', type); }}
                    onClick={() => add(type)}>
                    {React.createElement(T.icon, { size: 15, 'aria-hidden': true })}<span>{T.name}</span><RiAddLine size={14} className="cs-chip-plus" aria-hidden="true" />
                  </button>
                );
              })}
            </aside>
            <ol ref={listRef} className={`cs-flist${fields.length ? '' : ' is-empty'}`}
              onDragOver={(e) => e.preventDefault()} onDrop={onListDrop} onDragLeave={(e) => { if (e.target === e.currentTarget) setOver(null); }}>
              {!fields.length && <li className="cs-drop-hint">Drop a field here</li>}
              {fields.map((fl, i) => (
                <FieldRow key={fl._k} field={fl} index={i} count={fields.length}
                  onChange={(nf) => change(i, nf)} onRemove={remove} onMove={move} dnd={dnd} />
              ))}
            </ol>
          </div>
        </form>
      )}
    </Modal>
  );
}

// ── share dialog ─────────────────────────────────────────────────────────────
const EXPIRY = [{ d: 0, l: 'Never' }, { d: 1, l: '1 day' }, { d: 7, l: '7 days' }, { d: 30, l: '30 days' }, { d: 90, l: '90 days' }];

function ShareDialog({ set, onClose, toast, onChanged }) {
  const { user } = useAuth();
  const [kind, setKind] = useState('user');
  const [target, setTarget] = useState('');
  const [perm, setPerm] = useState('view');
  const [days, setDays] = useState(0);
  const [users, setUsers] = useState([]);
  const [teams, setTeams] = useState([]);
  const [shares, setShares] = useState(null);
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState(null);

  const loadShares = useCallback(async () => {
    try { setShares((await api.get(`${API}/api/credential-sets/${set.ROWID}/shares`, { fresh: true })).data.data || []); }
    catch (e) { toast.error(errMsg(e, 'Could not load shares')); setShares([]); }
  }, [set.ROWID, toast]);
  useEffect(() => {
    loadShares();
    Promise.allSettled([api.get(`${API_PEOPLE}/api/users`), api.get(`${API_PEOPLE}/api/teams`)]).then(([u, t]) => {
      if (u.status === 'fulfilled') setUsers((u.value.data.data || []).filter(x => String(x.user_id) !== String(user?.user_id)));
      if (t.status === 'fulfilled') setTeams(t.value.data.data || []);
    });
  }, [loadShares, user]);

  const share = async () => {
    if (!target) return toast.error(kind === 'team' ? 'Pick a team' : 'Pick a person');
    setBusy(true);
    try {
      const r = await api.post(`${API}/api/credential-sets/${set.ROWID}/shares`, { share_type: kind, shared_with: target, permissions: perm, expiry_days: days });
      toast.success(r.data.updated ? 'Access updated' : 'Shared');
      setTarget('');
      loadShares();
      onChanged();
    } catch (e) { toast.error(errMsg(e, 'Could not share')); } finally { setBusy(false); }
  };
  const revoke = async (s) => {
    setRevoking(s.ROWID);
    try {
      await api.delete(`${API}/api/credential-sets/shares/${s.ROWID}`);
      toast.success('Access removed');
      loadShares();
      onChanged();
    } catch (e) { toast.error(errMsg(e, 'Could not remove')); } finally { setRevoking(null); }
  };

  return (
    <Modal title={`Share “${set.name}”`} icon={<span className="cs-title-icon"><RiShareLine size={16} /></span>} onClose={onClose} busy={busy}>
      <div className="cs-share">
        <div className="cs-seg" role="tablist">
          <button type="button" role="tab" aria-selected={kind === 'user'} className={`cs-seg-btn${kind === 'user' ? ' is-on' : ''}`} onClick={() => { setKind('user'); setTarget(''); }}><RiUserLine size={15} /> Person</button>
          <button type="button" role="tab" aria-selected={kind === 'team'} className={`cs-seg-btn${kind === 'team' ? ' is-on' : ''}`} onClick={() => { setKind('team'); setTarget(''); }}><RiTeamLine size={15} /> Team</button>
        </div>
        <label className="cs-lbl">{kind === 'team' ? 'Team' : 'Person'}
          <select className="form-input" value={target} onChange={e => setTarget(e.target.value)}>
            <option value="">{kind === 'team' ? 'Choose a team…' : 'Choose a person…'}</option>
            {kind === 'team'
              ? teams.map(t => <option key={t.ROWID} value={t.ROWID}>{t.name}</option>)
              : users.map(x => <option key={x.user_id} value={x.email_id}>{`${x.first_name || ''} ${x.last_name || ''}`.trim() || x.email_id} ({x.email_id})</option>)}
          </select>
        </label>
        <div className="cs-share-opts">
          <div className="cs-lbl">Access
            <div className="cs-chips">
              <button type="button" className={`cs-pill${perm === 'view' ? ' is-on' : ''}`} onClick={() => setPerm('view')}>View only</button>
              <button type="button" className={`cs-pill${perm === 'edit' ? ' is-on' : ''}`} onClick={() => setPerm('edit')}>View & edit</button>
            </div>
          </div>
          <div className="cs-lbl">Expires
            <div className="cs-chips">
              {EXPIRY.map(x => <button key={x.d} type="button" className={`cs-pill${days === x.d ? ' is-on' : ''}`} onClick={() => setDays(x.d)}>{x.l}</button>)}
            </div>
          </div>
        </div>
        <button type="button" className="btn btn-primary cs-share-btn" onClick={share} disabled={busy || !target}>{busy ? 'Sharing…' : 'Share'}</button>

        <h3 className="cs-sub">Who has access</h3>
        {shares === null ? <div className="cs-skel cs-skel-sm" /> : !shares.length ? (
          <p className="cs-hint">Only you. Share it above.</p>
        ) : (
          <ul className="cs-share-list">
            {shares.map(s => (
              <li key={s.ROWID} className={s.is_expired ? 'is-expired' : ''}>
                <span className="cs-share-icon">{s.share_type === 'team' ? <RiTeamLine size={15} /> : <RiUserLine size={15} />}</span>
                <span className="cs-share-main">
                  <b>{s.label}</b>
                  <small>
                    {s.permissions.includes('edit') ? 'View & edit' : 'View only'} · {s.is_expired ? 'expired' : s.expiry ? `until ${formatDate(s.expiry)}` : 'no expiry'}
                    {s.share_type === 'user' ? (s.is_viewed ? ' · opened' : ' · not opened yet') : ''}
                  </small>
                </span>
                <button type="button" className="btn btn-secondary btn-sm cs-danger-hover" onClick={() => revoke(s)} disabled={revoking === s.ROWID}>
                  {revoking === s.ROWID ? 'Removing…' : 'Remove'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}

// ── page ─────────────────────────────────────────────────────────────────────
export default function CredentialSets() {
  const { toasts, toast, removeToast } = useToast();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState('mine');
  const [search, setSearch] = useState('');
  const [state, setState] = useState({ loading: true, mine: [], shared: [], error: '' });
  const [modal, setModal] = useState(null); // { kind: 'view'|'edit'|'new'|'share'|'delete', ... }
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setState(s => ({ ...s, loading: true, error: '' }));
    try {
      const r = await api.get(`${API}/api/credential-sets`, { fresh: true });
      setState({ loading: false, mine: r.data.mine || [], shared: r.data.shared || [], error: '' });
    } catch (e) {
      setState(s => ({ ...s, loading: false, error: errMsg(e, 'Could not load credential sets') }));
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  // Deep link from a notification: /credentials?open=<id>
  useEffect(() => {
    const id = params.get('open');
    if (id && /^\d+$/.test(id)) {
      setModal({ kind: 'view', id });
      const next = new URLSearchParams(params); next.delete('open'); setParams(next, { replace: true });
    }
  }, [params, setParams]);

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (tab === 'mine' ? state.mine : state.shared)
      .filter(s => !q || `${s.name} ${s.description} ${s.owner_name || ''}`.toLowerCase().includes(q));
  }, [tab, state, search]);

  const openEdit = async (d) => {
    // d from the viewer already has fields (secrets masked).
    setModal({ kind: 'edit', initial: d });
  };
  const doDelete = async () => {
    const d = modal.set;
    setDeleting(true);
    try {
      await api.delete(`${API}/api/credential-sets/${d.ROWID}`);
      toast.success(`Deleted “${d.name}”`);
      setModal(null);
      load();
    } catch (e) { toast.error(errMsg(e, 'Could not delete')); } finally { setDeleting(false); }
  };

  return (
    <div className="cs-page">
      <Toast toasts={toasts} removeToast={removeToast} />

      <div className="cs-header">
        <div>
          <h1 className="page-title">Credential sets</h1>
          <p className="page-subtitle">Keep everything for one service together: URLs, IDs and secrets. Share it as one item.</p>
        </div>
        <div className="cs-header-actions">
          <button type="button" className="btn btn-secondary cs-icon-btn" onClick={load} disabled={state.loading} aria-label="Refresh" title="Refresh">
            <RiRefreshLine size={16} className={state.loading ? 'cs-spin' : ''} />
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setModal({ kind: 'new' })}><RiAddLine size={16} /> New set</button>
        </div>
      </div>

      <div className="cs-toolbar">
        <div className="cs-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'mine'} className={`cs-tab${tab === 'mine' ? ' is-on' : ''}`} onClick={() => setTab('mine')}>
            My sets <span className="cs-count">{state.mine.length}</span>
          </button>
          <button type="button" role="tab" aria-selected={tab === 'shared'} className={`cs-tab${tab === 'shared' ? ' is-on' : ''}`} onClick={() => setTab('shared')}>
            Shared with me <span className="cs-count">{state.shared.length}</span>
          </button>
        </div>
        <label className="cs-search">
          <RiSearchLine size={15} aria-hidden="true" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search sets…" aria-label="Search credential sets" />
        </label>
      </div>

      {state.error ? (
        <div className="cs-state"><RiErrorWarningLine size={26} /><b>{state.error}</b><button type="button" className="btn btn-secondary btn-sm" onClick={load}>Try again</button></div>
      ) : state.loading && !list.length ? (
        <div className="cs-grid">{[0, 1, 2].map(i => <div key={i} className="cs-card cs-card-skel"><div className="cs-skel" /></div>)}</div>
      ) : !list.length ? (
        <div className="cs-state">
          <span className="cs-state-icon"><RiStackLine size={26} /></span>
          <b>{search ? 'No sets match your search' : tab === 'mine' ? 'No credential sets yet' : 'Nothing shared with you yet'}</b>
          <p>{tab === 'mine' ? 'Group an API key, its client ID and endpoint, or a database login, into one item you can share.' : 'When someone shares a credential set with you or your team, it appears here.'}</p>
          {tab === 'mine' && !search && <button type="button" className="btn btn-primary btn-sm" onClick={() => setModal({ kind: 'new' })}><RiAddLine size={15} /> New set</button>}
        </div>
      ) : (
        <div className="cs-grid">
          {list.map(s => (
            <button key={s.ROWID} type="button" className="cs-card" onClick={() => setModal({ kind: 'view', id: s.ROWID })}>
              <span className="cs-card-top">
                <span className="cs-card-icon"><RiStackLine size={18} /></span>
                <span className="cs-card-title">
                  <b>{s.name}</b>
                  {s.description && <small>{s.description}</small>}
                </span>
              </span>
              <span className="cs-card-stats">
                <span>{s.field_count} field{s.field_count === 1 ? '' : 's'}</span>
                {s.secret_count > 0 && <span className="cs-stat-secret"><RiShieldKeyholeLine size={13} /> {s.secret_count} secret{s.secret_count === 1 ? '' : 's'}</span>}
              </span>
              <span className="cs-card-foot">
                {s.is_owner
                  ? (s.share_count ? <span className="cs-shared-pill"><RiShareLine size={12} /> Shared with {s.share_count}</span> : <span className="cs-muted">Private</span>)
                  : <span className="cs-muted">From {s.owner_name}{s.via_team ? ' (team)' : ''}</span>}
                <span className="cs-muted">{s.is_owner ? `Updated ${formatRelative(s.updated_time)}` : (s.access_until ? `Until ${formatDate(s.access_until)}` : (s.permissions || []).includes('edit') ? 'Can edit' : 'View only')}</span>
              </span>
            </button>
          ))}
        </div>
      )}

      {modal?.kind === 'view' && (
        <Viewer id={modal.id} toast={toast} onClose={() => setModal(null)}
          onEdit={openEdit} onShare={(d) => setModal({ kind: 'share', set: d })} onDelete={(d) => setModal({ kind: 'delete', set: d })} />
      )}
      {(modal?.kind === 'new' || modal?.kind === 'edit') && (
        <Editor initial={modal.initial} toast={toast} onClose={() => setModal(modal.initial ? { kind: 'view', id: modal.initial.ROWID } : null)}
          onSaved={(msg) => { toast.success(msg); const id = modal.initial?.ROWID; setModal(id ? { kind: 'view', id } : null); load(); }} />
      )}
      {modal?.kind === 'share' && (
        <ShareDialog set={modal.set} toast={toast} onChanged={load} onClose={() => setModal({ kind: 'view', id: modal.set.ROWID })} />
      )}
      {modal?.kind === 'delete' && (
        <Modal title="Delete credential set?" icon={<span className="cs-title-icon cs-title-danger"><RiDeleteBinLine size={16} /></span>}
          onClose={() => setModal({ kind: 'view', id: modal.set.ROWID })} busy={deleting}
          footer={<>
            <button type="button" className="btn btn-secondary" onClick={() => setModal({ kind: 'view', id: modal.set.ROWID })} disabled={deleting}>Cancel</button>
            <button type="button" className="btn btn-danger" onClick={doDelete} disabled={deleting}>{deleting ? 'Deleting…' : 'Delete'}</button>
          </>}>
          <p className="cs-hint">“{modal.set.name}” and all its fields will be deleted, and everyone it is shared with loses access. This cannot be undone.</p>
        </Modal>
      )}
    </div>
  );
}
