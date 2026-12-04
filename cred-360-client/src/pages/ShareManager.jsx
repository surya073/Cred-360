import React, { useEffect, useState, useCallback, useMemo } from 'react';
import axios from '../services/api';
import Toast, { useToast } from '../components/Toast';
import DataTable from '../components/DataTable';
import { formatDate, formatDateTime } from '../utils/dateHelper';
import {
  RiShareLine, RiRefreshLine, RiDeleteBinLine,
  RiUserLine, RiTeamLine, RiGlobalLine,
  RiFolderLine, RiKeyLine, RiTimeLine,
  RiEyeLine, RiShieldLine, RiStackLine, RiAlarmWarningLine,
} from 'react-icons/ri';
import CloseButton from '../components/CloseButton';
import { Num } from '../components/Skeleton';

// Every share the signed-in user created: passwords and folders (/api/shares/my) and credential
// sets (/api/credential-sets/shares/mine). Rows carry _kind and a unique _key because ROWIDs come
// from two different tables.

const API = '/server/cred_360_function';
const SOON_MS = 3 * 86400e3;

const SHARE_TYPE_ICON = {
  user:            <RiUserLine size={14} />,
  team:            <RiTeamLine size={14} />,
  external:        <RiGlobalLine size={14} />,
  folder:          <RiFolderLine size={14} />,
  external_folder: <RiFolderLine size={14} />,
};

const SHARE_TYPE_LABEL = {
  user:            'User',
  team:            'Team',
  external:        'External',
  folder:          'Folder',
  external_folder: 'External Folder',
};

const KIND = {
  password: { label: 'Password',       icon: <RiKeyLine size={13} /> },
  folder:   { label: 'Folder',         icon: <RiFolderLine size={13} /> },
  set:      { label: 'Credential set', icon: <RiStackLine size={13} /> },
};

const SHARE_TYPE_COLOR = {
  user:            { bg: 'rgba(59, 130, 246, 0.12)', color: '#2563eb' },
  team:            { bg: 'rgba(34, 197, 94, 0.12)',  color: '#16a34a' },
  external:        { bg: 'rgba(168, 85, 247, 0.12)', color: '#9333ea' },
  folder:          { bg: 'rgba(234, 179, 8, 0.14)',  color: '#ca8a04' },
  external_folder: { bg: 'rgba(249, 115, 22, 0.14)', color: '#ea580c' },
};

const expiryMs = (expiry) => (expiry ? new Date(String(expiry).replace(' ', 'T') + 'Z').getTime() : Infinity);

const timeLeft = (expiry) => {
  if (!expiry) return 'No Expiry';
  const diff = expiryMs(expiry) - Date.now();
  if (diff <= 0) return 'Expired';
  const d = Math.floor(diff / 86400000);
  const h = Math.floor(diff / 3600000);
  const m = Math.floor((diff % 3600000) / 60000);
  if (d > 0) return `${d}d ${h % 24}h left`;
  if (h > 0) return `${h}h ${m}m left`;
  return `${m}m left`;
};

const revokeUrl = (row) => (row._kind === 'set'
  ? `${API}/api/credential-sets/shares/${row.ROWID}`
  : `${API}/api/shares/${row.ROWID}/revoke`);

const ShareManager = () => {
  const { toasts, removeToast, toast } = useToast();

  const [shares, setShares]       = useState([]);
  const [loading, setLoading]     = useState(true);
  const [revokeRows, setRevokeRows] = useState(null); // rows awaiting confirmation (one or many)
  const [revoking, setRevoking]   = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing]   = useState(false);
  const [selected, setSelected]   = useState([]);

  const fetchShares = useCallback(async () => {
    setLoading(true);
    try {
      const [pw, sets] = await Promise.allSettled([
        axios.get(`${API}/api/shares/my`),
        axios.get(`${API}/api/credential-sets/shares/mine`, { fresh: true }),
      ]);
      const out = [];
      if (pw.status === 'fulfilled' && pw.value.data.success) {
        (pw.value.data.data || []).forEach(s => {
          const isFolder = s.share_type === 'folder' || s.share_type === 'external_folder';
          out.push({ ...s, _kind: isFolder ? 'folder' : 'password', _key: `p${s.ROWID}`, _item: (isFolder ? s.folder_name : s.password_name) || 'Unknown' });
        });
      }
      if (sets.status === 'fulfilled' && sets.value.data.success) {
        (sets.value.data.data || []).forEach(s => {
          out.push({ ...s, _kind: 'set', _key: `s${s.ROWID}`, _item: s.set_name || 'Unknown', item_is_active: true });
        });
      }
      if (pw.status === 'rejected' && sets.status === 'rejected') toast.error('Failed to load shares');
      else if (pw.status === 'rejected' || sets.status === 'rejected') toast.error('Some shares could not be loaded');
      setShares(out);
      setSelected([]);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { fetchShares(); }, [fetchShares]);

  const byKey = useMemo(() => Object.fromEntries(shares.map(s => [s._key, s])), [shares]);

  const handleRevoke = async () => {
    const rows = revokeRows || [];
    setRevoking(true);
    let ok = 0;
    const failed = [];
    for (const row of rows) {
      try { await axios.delete(revokeUrl(row)); ok += 1; } catch (e) { failed.push(row._item); }
    }
    setRevoking(false);
    setRevokeRows(null);
    if (ok) toast.success(ok === 1 ? 'Share revoked' : `${ok} shares revoked`);
    if (failed.length) toast.error(`Could not revoke: ${failed.slice(0, 3).join(', ')}${failed.length > 3 ? '…' : ''}`);
    fetchShares();
  };

  const handleClearExpired = async () => {
    setClearing(true);
    try {
      const [a, b] = await Promise.allSettled([
        axios.delete(`${API}/api/shares/expired/mine`),
        axios.delete(`${API}/api/credential-sets/shares/expired/mine`),
      ]);
      const n = (a.status === 'fulfilled' ? a.value.data.removed || 0 : 0) + (b.status === 'fulfilled' ? b.value.data.removed || 0 : 0);
      if (a.status === 'rejected' && b.status === 'rejected') throw a.reason;
      toast.success(`Cleared ${n} expired share(s)`);
      setClearOpen(false);
      fetchShares();
    } catch (e) {
      toast.error('Clear failed: ' + (e.response?.data?.error || e.message));
    } finally {
      setClearing(false);
    }
  };

  const rows = useMemo(() => shares.map(s => ({
    ...s,
    _who: s.shared_with_label || s.shared_with || '',
    _soon: !s.is_expired && expiryMs(s.expiry) - Date.now() < SOON_MS,
  })), [shares]);

  const activeCount  = rows.filter(s => !s.is_expired).length;
  const expiredCount = rows.filter(s => s.is_expired).length;
  const soonCount    = rows.filter(s => s._soon).length;
  const viewedCount  = rows.filter(s => s.is_viewed === 'true' || s.is_viewed === true).length;

  const columns = [
    {
      key: '_item', label: 'Shared Item', sortable: true,
      render: (share) => {
        const typeStyle = SHARE_TYPE_COLOR[share.share_type] || SHARE_TYPE_COLOR.user;
        return (
          <div className="flex gap-8" style={{ alignItems: 'center' }}>
            <div className="pw-icon" style={{ background: typeStyle.bg, color: typeStyle.color }}>{KIND[share._kind].icon}</div>
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <span className="td-bold">{share._item}</span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{KIND[share._kind].label}</span>
            </div>
          </div>
        );
      },
    },
    { key: '_who', label: 'Shared With', sortable: true, render: (s) => <span className="td-muted">{s._who}</span> },
    {
      key: 'share_type', label: 'Type', sortable: true,
      render: (share) => {
        const typeStyle = SHARE_TYPE_COLOR[share.share_type] || SHARE_TYPE_COLOR.user;
        return (
          <span className="badge" style={{ background: typeStyle.bg, color: typeStyle.color, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            {SHARE_TYPE_ICON[share.share_type]}
            {SHARE_TYPE_LABEL[share.share_type] || share.share_type}
          </span>
        );
      },
    },
    {
      key: 'permissions', label: 'Access',
      render: (s) => {
        const p = Array.isArray(s.permissions) ? s.permissions : String(s.permissions || '').split(',').filter(Boolean);
        if (!p.length) return <span className="td-muted">—</span>;
        return <span className="td-muted" style={{ fontSize: 12.5 }}>{p.includes('delete') ? 'Full' : p.includes('edit') ? 'View & edit' : 'View only'}</span>;
      },
    },
    {
      key: 'status', label: 'Status',
      render: (share) => share.is_expired
        ? <span className="badge badge-danger">Expired</span>
        : !share.item_is_active
          ? <span className="badge badge-warning">Item Inactive</span>
          : share._soon
            ? <span className="badge badge-warning">Expiring soon</span>
            : <span className="badge badge-success">Active</span>,
    },
    {
      key: 'is_viewed', label: 'Viewed',
      render: (share) => (share.is_viewed === 'true' || share.is_viewed === true)
        ? <span className="badge badge-info">Viewed</span>
        : <span className="badge" style={{ background: 'var(--bg-tertiary)', color: 'var(--text-muted)' }}>{share.share_type === 'team' ? '—' : 'Not viewed'}</span>,
    },
    {
      key: 'expiry', label: 'Expires', sortable: true,
      sortValue: (s) => expiryMs(s.expiry),
      render: (share) => (
        <>
          <div style={{ fontSize: 12, fontWeight: 500, color: share.is_expired ? 'var(--danger)' : share._soon ? 'var(--warning)' : 'var(--text-primary)' }}>
            {timeLeft(share.expiry)}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
            {share.expiry ? formatDateTime(share.expiry) : '—'}
          </div>
        </>
      ),
    },
    {
      key: 'created_time', label: 'Shared On', sortable: true,
      render: (s) => <span className="td-muted" style={{ fontSize: 12.5 }}>{formatDate(s.created_time)}</span>,
    },
    {
      key: 'actions', label: 'Actions', align: 'right',
      render: (share) => (
        <button className="icon-btn danger" onClick={(e) => { e.stopPropagation(); setRevokeRows([share]); }} title={share.is_expired ? 'Remove expired share' : 'Revoke share'}>
          <RiDeleteBinLine size={15} />
        </button>
      ),
    },
  ];

  const stat = (icon, tone, value, label) => (
    <div className="stat-card">
      <div className="stat-icon" style={{ background: `var(--tone-${tone}-bg)`, color: `var(--tone-${tone})` }}>{icon}</div>
      <div className="stat-info">
        <div className="stat-value"><Num loading={loading}>{value}</Num></div>
        <div className="stat-label">{label}</div>
      </div>
    </div>
  );

  const pending = revokeRows || [];

  return (
    <div>
      <Toast toasts={toasts} removeToast={removeToast} />

      <div className="page-header flex-between">
        <div>
          <h1 className="page-title">Share Manager</h1>
          <p className="page-subtitle">Every password, folder and credential set you have shared, in one place.</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {expiredCount > 0 && (
            <button className="btn btn-danger" onClick={() => setClearOpen(true)}>
              <RiDeleteBinLine size={16} /> Clear {expiredCount} expired
            </button>
          )}
          <button className="btn btn-secondary" onClick={fetchShares} aria-label="Refresh" title="Refresh">
            <RiRefreshLine size={16} />
          </button>
        </div>
      </div>

      <div className="stats-grid" style={{ marginBottom: 16 }}>
        {stat(<RiShareLine size={20} />, 'blue', rows.length, 'Total Shares')}
        {stat(<RiShieldLine size={20} />, 'green', activeCount, 'Active')}
        {stat(<RiAlarmWarningLine size={20} />, 'amber', soonCount, 'Expiring in 3 days')}
        {stat(<RiTimeLine size={20} />, 'red', expiredCount, 'Expired')}
        {stat(<RiEyeLine size={20} />, 'violet', viewedCount, 'Viewed')}
      </div>

      <DataTable
        columns={columns}
        rows={rows}
        rowKey="_key"
        loading={loading}
        gridView
        viewKey="shares"
        dateField="created_time"
        searchKeys={['_item', '_who', 'share_type']}
        searchPlaceholder="Search item, recipient or type…"
        selectable
        selected={selected}
        onSelectedChange={setSelected}
        bulkActions={(sel) => (
          <button className="btn btn-danger btn-sm" onClick={() => setRevokeRows(sel.map(k => byKey[k]).filter(Boolean))}>
            <RiDeleteBinLine size={14} /> Revoke ({sel.length})
          </button>
        )}
        filters={[
          { key: '_kind', label: 'All items', options: Object.keys(KIND).map(k => ({ value: k, label: KIND[k].label })) },
          { key: 'status', label: 'All status', options: [{ value: 'active', label: 'Active' }, { value: 'soon', label: 'Expiring soon' }, { value: 'expired', label: 'Expired' }],
            match: (r, v) => (v === 'expired' ? !!r.is_expired : v === 'soon' ? r._soon : !r.is_expired) },
          { key: 'share_type', label: 'All types', options: Object.keys(SHARE_TYPE_LABEL).map(k => ({ value: k, label: SHARE_TYPE_LABEL[k] })) },
        ]}
        onRefresh={fetchShares}
        emptyIcon={<RiShareLine size={34} />}
        emptyText="No shares created yet"
      />

      {clearOpen && (
        <div className="modal-overlay" onClick={() => !clearing && setClearOpen(false)}>
          <div className="modal modal-sm" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">Clear expired shares</h2>
              <CloseButton onClick={() => setClearOpen(false)} disabled={clearing} />
            </div>
            <div className="modal-body">
              <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginBottom: 12 }}>
                Remove all {expiredCount} expired shares you created?
              </p>
              <div className="share-info-box">
                <RiShieldLine size={14} />
                Expired shares already grant no access. This only removes the records, including their viewed history.
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setClearOpen(false)} disabled={clearing}>Cancel</button>
              <button className="btn btn-danger" onClick={handleClearExpired} disabled={clearing}>
                {clearing ? 'Clearing...' : 'Clear expired'}
              </button>
            </div>
          </div>
        </div>
      )}

      {pending.length > 0 && (
        <div className="modal-overlay" onClick={() => !revoking && setRevokeRows(null)}>
          <div className="modal modal-sm" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">{pending.length === 1 ? 'Revoke share' : `Revoke ${pending.length} shares`}</h2>
              <CloseButton onClick={() => setRevokeRows(null)} disabled={revoking} />
            </div>
            <div className="modal-body">
              <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginBottom: 12 }}>
                {pending.length === 1
                  ? <>Stop sharing <b>{pending[0]._item}</b> with <b>{pending[0]._who || 'this recipient'}</b>?</>
                  : <>Stop these {pending.length} shares? ({pending.slice(0, 3).map(r => r._item).join(', ')}{pending.length > 3 ? '…' : ''})</>}
              </p>
              <div className="share-info-box">
                <RiShieldLine size={14} />
                Recipients lose access immediately.
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setRevokeRows(null)} disabled={revoking}>Cancel</button>
              <button className="btn btn-danger" onClick={handleRevoke} disabled={revoking}>
                {revoking ? 'Revoking...' : 'Revoke Access'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ShareManager;
