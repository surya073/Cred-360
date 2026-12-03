import React, { useCallback, useEffect, useRef, useState } from 'react';
import api from '../services/api';
import Toast, { useToast } from '../components/Toast';
import { useAuth } from '../context/AuthContext';
import BugReportModal, { BUG_CATEGORIES, BUG_SEVERITIES, BUG_STATUSES, labelOf } from '../components/BugReportModal';
import { formatDateTime, formatRelative } from '../utils/dateHelper';
import {
  RiBugLine, RiAddLine, RiRefreshLine, RiErrorWarningLine, 
  RiArrowLeftSLine, RiArrowRightSLine, RiImageLine, RiExternalLinkLine, RiLoader4Line,
} from 'react-icons/ri';
import CloseButton from '../components/CloseButton';

const API = '/server/cred_360_function';
const API_PEOPLE = '/server/cred_360_people_function';
const LIMIT = 20;

const SEVERITY_TONE = { critical: 'danger', high: 'warning', medium: 'info', low: 'neutral' };
const STATUS_TONE = { open: 'info', in_progress: 'warning', resolved: 'success', closed: 'neutral', wont_fix: 'muted' };

const isTrue = (v) => v === true || v === 'true' || v === 1 || v === '1';

const SeverityBadge = ({ value }) => (
  <span className={`br-badge br-tone-${SEVERITY_TONE[value] || 'neutral'}`}>{labelOf(BUG_SEVERITIES, value)}</span>
);
const StatusBadge = ({ value }) => (
  <span className={`br-badge br-badge-dot br-tone-${STATUS_TONE[value] || 'neutral'}`}>{labelOf(BUG_STATUSES, value)}</span>
);

const errMsg = (err, fallback) => err?.response?.data?.error || err?.response?.data?.message || fallback;

// ── Screenshot (fetched as a blob so auth / errors are handled like any API call) ──
function Screenshot({ reportId }) {
  const [state, setState] = useState({ loading: true, url: null, error: '' });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    let url = null;
    setState({ loading: true, url: null, error: '' });
    api.get(`${API}/api/bug-reports/${encodeURIComponent(reportId)}/screenshot`, { responseType: 'blob', fresh: true })
      .then((res) => {
        if (!alive) return;
        url = URL.createObjectURL(res.data);
        setState({ loading: false, url, error: '' });
      })
      .catch((err) => {
        if (alive) setState({ loading: false, url: null, error: err?.response?.status === 404 ? 'Screenshot not found.' : 'Could not load the screenshot.' });
      });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [reportId, nonce]);

  if (state.loading) return <div className="br-shot-frame br-skel" aria-label="Loading screenshot" />;
  if (state.error) {
    return (
      <div className="br-shot-frame br-shot-empty">
        <RiErrorWarningLine size={18} aria-hidden="true" />
        <span>{state.error}</span>
        <button type="button" className="btn btn-secondary br-btn-sm" onClick={() => setNonce((n) => n + 1)}>Retry</button>
      </div>
    );
  }
  return (
    <a className="br-shot-frame br-shot-link" href={state.url} target="_blank" rel="noopener noreferrer" title="Open full size">
      <img src={state.url} alt="Attached screenshot" />
      <span className="br-shot-open"><RiExternalLinkLine size={14} /> Full size</span>
    </a>
  );
}

// ── Detail drawer ──
function ReportDrawer({ report, isAdmin, users, usersLoading, onClose, onUpdated, toast }) {
  const [draft, setDraft] = useState({ status: '', assigned_to: '', resolution_notes: '' });
  const [saving, setSaving] = useState(false);
  const closeRef = useRef(null);

  useEffect(() => {
    setDraft({
      status: report.status || 'open',
      assigned_to: report.assigned_to ? String(report.assigned_to) : '',
      resolution_notes: report.resolution_notes || '',
    });
  }, [report]);

  useEffect(() => { closeRef.current?.focus(); }, [report.ROWID]);

  const changes = {};
  if (draft.status !== (report.status || 'open')) changes.status = draft.status;
  if (draft.assigned_to !== (report.assigned_to ? String(report.assigned_to) : '')) changes.assigned_to = draft.assigned_to || null;
  if (draft.resolution_notes !== (report.resolution_notes || '')) changes.resolution_notes = draft.resolution_notes;
  const dirty = Object.keys(changes).length > 0;

  const save = async () => {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      const res = await api.patch(`${API}/api/bug-reports/${encodeURIComponent(report.ROWID)}`, changes);
      if (res.data?.success === false) throw Object.assign(new Error(), { response: res });
      const updated = res.data?.data || {};
      // Fill in a display name the server may not echo back.
      let assignedName = updated.assigned_to_name;
      if (assignedName === undefined && 'assigned_to' in changes) {
        const u = users.find((x) => String(x.ROWID) === String(changes.assigned_to));
        assignedName = u ? (u.name || u.email) : null;
      }
      onUpdated({ ...report, ...changes, ...updated, ...(assignedName !== undefined ? { assigned_to_name: assignedName } : {}) });
      toast.success('Report updated');
    } catch (err) {
      toast.error(errMsg(err, 'Could not update the report'));
    } finally {
      setSaving(false);
    }
  };

  const reporter = report.reporter_name || report.reporter_email || '—';
  const sameOrigin = (() => {
    try { return new URL(report.page_url).origin === window.location.origin; } catch (e) { return false; }
  })();
  const assigneeKnown = !draft.assigned_to || users.some((u) => String(u.ROWID) === draft.assigned_to);

  return (
    <div className="modal-overlay br-drawer-overlay" onClick={() => { if (!saving) onClose(); }}>
      <aside
        className="br-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="br-drawer-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="br-drawer-head">
          <div className="br-drawer-head-text">
            <span className="br-ref br-mono">{report.bug_reference || `#${report.ROWID}`}</span>
            <h2 className="br-drawer-title" id="br-drawer-title">{report.title}</h2>
            <div className="br-badges">
              <StatusBadge value={report.status} />
              <SeverityBadge value={report.severity} />
              <span className="br-badge br-tone-neutral">{labelOf(BUG_CATEGORIES, report.category)}</span>
            </div>
          </div>
          <CloseButton ref={closeRef} className="br-close" onClick={onClose} label="Close details" disabled={saving} />
        </header>

        <div className="br-drawer-body">
          <section className="br-section">
            <h3 className="br-section-title">Description</h3>
            <p className="br-desc">{report.description}</p>
          </section>

          <section className="br-section">
            <h3 className="br-section-title">Details</h3>
            <dl className="br-kv">
              <dt>Reported by</dt>
              <dd>{reporter}{report.reporter_name && report.reporter_email ? <span className="br-muted"> · {report.reporter_email}</span> : null}</dd>
              <dt>Reported</dt>
              <dd>{formatDateTime(report.created_time)}</dd>
              <dt>Last updated</dt>
              <dd>{formatDateTime(report.updated_time)}</dd>
              <dt>Assigned to</dt>
              <dd>{report.assigned_to_name || (report.assigned_to ? `User ${report.assigned_to}` : 'Unassigned')}</dd>
              <dt>Page</dt>
              <dd className="br-mono br-break">
                {report.page_url
                  ? (sameOrigin ? <a href={report.page_url} className="br-link">{report.page_url}</a> : report.page_url)
                  : '—'}
              </dd>
              <dt>Browser</dt>
              <dd className="br-mono br-pre br-break">{report.browser_info || '—'}</dd>
            </dl>
          </section>

          {!isAdmin && report.resolution_notes && (
            <section className="br-section">
              <h3 className="br-section-title">Resolution notes</h3>
              <p className="br-desc">{report.resolution_notes}</p>
            </section>
          )}

          <section className="br-section">
            <h3 className="br-section-title">Screenshot</h3>
            {isTrue(report.has_screenshot)
              ? <Screenshot reportId={report.ROWID} />
              : <p className="br-muted br-inline-icon"><RiImageLine size={15} aria-hidden="true" /> No screenshot attached.</p>}
          </section>

          {isAdmin && (
            <section className="br-section br-triage">
              <h3 className="br-section-title">Triage</h3>
              <div className="br-grid-2">
                <div className="br-field">
                  <label className="form-label" htmlFor="br-d-status">Status</label>
                  <select
                    id="br-d-status"
                    className="form-input br-input"
                    value={draft.status}
                    onChange={(e) => setDraft((d) => ({ ...d, status: e.target.value }))}
                    disabled={saving}
                  >
                    {BUG_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </select>
                </div>
                <div className="br-field">
                  <label className="form-label" htmlFor="br-d-assignee">Assignee</label>
                  <select
                    id="br-d-assignee"
                    className="form-input br-input"
                    value={draft.assigned_to}
                    onChange={(e) => setDraft((d) => ({ ...d, assigned_to: e.target.value }))}
                    disabled={saving || usersLoading}
                  >
                    <option value="">{usersLoading ? 'Loading users…' : 'Unassigned'}</option>
                    {!assigneeKnown && (
                      <option value={draft.assigned_to}>{report.assigned_to_name || `User ${draft.assigned_to}`}</option>
                    )}
                    {users.map((u) => (
                      <option key={u.ROWID} value={String(u.ROWID)}>{u.name || u.email}{u.name && u.email ? ` (${u.email})` : ''}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="br-field">
                <label className="form-label" htmlFor="br-d-notes">Resolution notes</label>
                <textarea
                  id="br-d-notes"
                  className="form-input br-textarea"
                  rows={4}
                  maxLength={5000}
                  value={draft.resolution_notes}
                  onChange={(e) => setDraft((d) => ({ ...d, resolution_notes: e.target.value }))}
                  placeholder="What was found, what was changed, or why it won't be fixed."
                  disabled={saving}
                />
              </div>
            </section>
          )}
        </div>

        {isAdmin && (
          <footer className="br-drawer-foot">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>Close</button>
            <button type="button" className="btn btn-primary" onClick={save} disabled={!dirty || saving} aria-busy={saving}>
              {saving ? <><RiLoader4Line size={16} className="br-spin" /> Saving…</> : 'Save changes'}
            </button>
          </footer>
        )}
      </aside>
    </div>
  );
}

// ── Page ──
export default function BugReports() {
  const { user } = useAuth();
  const { toasts, removeToast, toast } = useToast();
  const roleName = (user?.role_details?.role_name || '').toLowerCase();
  const [serverAdmin, setServerAdmin] = useState(false);
  const isAdmin = roleName === 'admin' || roleName === 'app administrator' || serverAdmin;

  const [tab, setTab] = useState('mine');
  const [filters, setFilters] = useState({ status: '', severity: '', category: '' });
  const [page, setPage] = useState(1);
  const [state, setState] = useState({ loading: true, error: '', items: [], total: 0 });
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [users, setUsers] = useState([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const usersRequested = useRef(false);

  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: '' }));
    const params = { scope: tab, page, limit: LIMIT };
    Object.entries(filters).forEach(([k, v]) => { if (v) params[k] = v; });
    api.get(`${API}/api/bug-reports`, { params, fresh: true })
      .then((res) => {
        if (!alive) return;
        const d = res.data || {};
        if (d.success === false) throw Object.assign(new Error(), { response: res });
        if (isTrue(d.is_admin)) setServerAdmin(true);
        setState({ loading: false, error: '', items: Array.isArray(d.data) ? d.data : [], total: Number(d.total) || 0 });
      })
      .catch((err) => {
        if (!alive) return;
        if (err?.response?.status === 403 && tab === 'all') {
          setTab('mine');
          setPage(1);
          return;
        }
        setState({ loading: false, error: errMsg(err, 'Could not load bug reports.'), items: [], total: 0 });
      });
    return () => { alive = false; };
  }, [tab, page, filters, reload]);

  // Admins need the user list for assignment; load it once, the first time a report is opened.
  useEffect(() => {
    if (!isAdmin || !selected || usersRequested.current) return;
    usersRequested.current = true;
    setUsersLoading(true);
    api.get(`${API_PEOPLE}/api/users`, { fresh: true })
      .then((res) => {
        const list = Array.isArray(res.data?.data) ? res.data.data : [];
        setUsers(list.filter((u) => u.status !== 'DISABLE' && u.status !== 'DISABLED')
          .sort((a, b) => (a.name || a.email || '').localeCompare(b.name || b.email || '')));
      })
      .catch(() => toast.error('Could not load users for assignment'))
      .finally(() => setUsersLoading(false));
  }, [isAdmin, selected, toast]);

  const setFilter = (key) => (e) => {
    const value = e.target.value;
    setFilters((f) => ({ ...f, [key]: value }));
    setPage(1);
  };
  const clearFilters = () => { setFilters({ status: '', severity: '', category: '' }); setPage(1); };
  const hasFilters = !!(filters.status || filters.severity || filters.category);

  const switchTab = (t) => {
    if (t === tab) return;
    setTab(t);
    setPage(1);
  };

  const onUpdated = useCallback((report) => {
    setState((s) => ({ ...s, items: s.items.map((r) => (String(r.ROWID) === String(report.ROWID) ? report : r)) }));
    setSelected(report);
  }, []);

  const onSubmitted = () => {
    if (tab === 'mine' && page === 1) setReload((n) => n + 1);
  };

  const onViewReports = () => {
    setModalOpen(false);
    setTab('mine');
    setPage(1);
    setReload((n) => n + 1);
  };

  const totalPages = Math.max(1, Math.ceil(state.total / LIMIT));
  const showReporter = tab === 'all';
  const onRowKey = (r) => (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(r); }
  };

  return (
    <div className="br-page">
      <Toast toasts={toasts} removeToast={removeToast} />

      <div className="br-header">
        <div>
          <h1 className="page-title">Bug reports</h1>
          <p className="page-subtitle">Report problems with CRED 360 and follow their progress.</p>
        </div>
        <div className="br-header-actions">
          <button type="button" className="btn btn-secondary br-icon-btn" onClick={() => setReload((n) => n + 1)} aria-label="Refresh" title="Refresh" disabled={state.loading}>
            <RiRefreshLine size={16} className={state.loading ? 'br-spin' : ''} />
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setModalOpen(true)}>
            <RiAddLine size={16} /> Report a bug
          </button>
        </div>
      </div>

      <div className="br-toolbar">
        <div className="br-tabs" role="tablist" aria-label="Report scope">
          <button type="button" role="tab" aria-selected={tab === 'mine'} className={`br-tab${tab === 'mine' ? ' is-active' : ''}`} onClick={() => switchTab('mine')}>
            My reports
          </button>
          {isAdmin && (
            <button type="button" role="tab" aria-selected={tab === 'all'} className={`br-tab${tab === 'all' ? ' is-active' : ''}`} onClick={() => switchTab('all')}>
              All reports
            </button>
          )}
        </div>

        <div className="br-filters">
          <select className="form-input br-filter" value={filters.status} onChange={setFilter('status')} aria-label="Filter by status">
            <option value="">All statuses</option>
            {BUG_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
          <select className="form-input br-filter" value={filters.severity} onChange={setFilter('severity')} aria-label="Filter by severity">
            <option value="">All severities</option>
            {BUG_SEVERITIES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
          <select className="form-input br-filter" value={filters.category} onChange={setFilter('category')} aria-label="Filter by category">
            <option value="">All categories</option>
            {BUG_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
          {hasFilters && (
            <button type="button" className="btn btn-secondary br-btn-sm" onClick={clearFilters}>Clear</button>
          )}
        </div>
      </div>

      <div className="br-panel" role="tabpanel" aria-busy={state.loading}>
        {state.loading ? (
          <div className="br-skeleton" aria-label="Loading reports">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="br-skel-row">
                <span className="br-skel br-skel-a" />
                <span className="br-skel br-skel-b" />
                <span className="br-skel br-skel-c" />
              </div>
            ))}
          </div>
        ) : state.error ? (
          <div className="br-state" role="alert">
            <span className="br-state-icon br-state-error"><RiErrorWarningLine size={26} /></span>
            <p className="br-state-title">Something went wrong</p>
            <p className="br-muted">{state.error}</p>
            <button type="button" className="btn btn-secondary" onClick={() => setReload((n) => n + 1)}>
              <RiRefreshLine size={16} /> Retry
            </button>
          </div>
        ) : state.items.length === 0 ? (
          <div className="br-state">
            <span className="br-state-icon"><RiBugLine size={26} /></span>
            <p className="br-state-title">{hasFilters ? 'No reports match these filters' : tab === 'mine' ? "You haven't reported any bugs" : 'No bug reports yet'}</p>
            <p className="br-muted">{hasFilters ? 'Try clearing a filter.' : 'Found something broken? Let us know.'}</p>
            {hasFilters
              ? <button type="button" className="btn btn-secondary" onClick={clearFilters}>Clear filters</button>
              : <button type="button" className="btn btn-primary" onClick={() => setModalOpen(true)}><RiAddLine size={16} /> Report a bug</button>}
          </div>
        ) : (
          <>
            {/* Desktop table */}
            <div className="br-table-wrap">
              <table className="br-table">
                <thead>
                  <tr>
                    <th scope="col">Reference</th>
                    <th scope="col">Title</th>
                    {showReporter && <th scope="col">Reporter</th>}
                    <th scope="col">Category</th>
                    <th scope="col">Severity</th>
                    <th scope="col">Status</th>
                    <th scope="col">Assignee</th>
                    <th scope="col">Reported</th>
                  </tr>
                </thead>
                <tbody>
                  {state.items.map((r) => (
                    <tr key={r.ROWID} tabIndex={0} onClick={() => setSelected(r)} onKeyDown={onRowKey(r)} aria-label={`Open ${r.bug_reference || r.title}`}>
                      <td className="br-mono br-nowrap">{r.bug_reference || `#${r.ROWID}`}</td>
                      <td className="br-cell-title"><span title={r.title}>{r.title}</span></td>
                      {showReporter && <td className="br-cell-clip" title={r.reporter_email || ''}>{r.reporter_name || r.reporter_email || '—'}</td>}
                      <td className="br-nowrap">{labelOf(BUG_CATEGORIES, r.category)}</td>
                      <td><SeverityBadge value={r.severity} /></td>
                      <td><StatusBadge value={r.status} /></td>
                      <td className="br-cell-clip">{r.assigned_to_name || (r.assigned_to ? `User ${r.assigned_to}` : <span className="br-muted">—</span>)}</td>
                      <td className="br-nowrap" title={formatDateTime(r.created_time)}>{formatRelative(r.created_time)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile cards */}
            <ul className="br-cards">
              {state.items.map((r) => (
                <li key={r.ROWID}>
                  <button type="button" className="br-card" onClick={() => setSelected(r)}>
                    <span className="br-card-top">
                      <span className="br-mono br-ref">{r.bug_reference || `#${r.ROWID}`}</span>
                      <span className="br-muted br-small">{formatRelative(r.created_time)}</span>
                    </span>
                    <span className="br-card-title">{r.title}</span>
                    <span className="br-badges">
                      <StatusBadge value={r.status} />
                      <SeverityBadge value={r.severity} />
                      <span className="br-badge br-tone-neutral">{labelOf(BUG_CATEGORIES, r.category)}</span>
                    </span>
                    {showReporter && (
                      <span className="br-muted br-small br-card-meta">By {r.reporter_name || r.reporter_email || '—'}</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}

        {!state.loading && !state.error && state.total > 0 && (
          <nav className="br-pager" aria-label="Pagination">
            <span className="br-muted br-small">
              {(page - 1) * LIMIT + 1}–{Math.min(page * LIMIT, state.total)} of {state.total}
            </span>
            <div className="br-pager-btns">
              <button type="button" className="btn btn-secondary br-icon-btn" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1} aria-label="Previous page">
                <RiArrowLeftSLine size={18} />
              </button>
              <span className="br-small">Page {page} of {totalPages}</span>
              <button type="button" className="btn btn-secondary br-icon-btn" onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page >= totalPages} aria-label="Next page">
                <RiArrowRightSLine size={18} />
              </button>
            </div>
          </nav>
        )}
      </div>

      {selected && (
        <ReportDrawer
          report={selected}
          isAdmin={isAdmin}
          users={users}
          usersLoading={usersLoading}
          onClose={() => setSelected(null)}
          onUpdated={onUpdated}
          toast={toast}
        />
      )}

      <BugReportModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onSubmitted={onSubmitted}
        onViewReports={onViewReports}
      />
    </div>
  );
}
