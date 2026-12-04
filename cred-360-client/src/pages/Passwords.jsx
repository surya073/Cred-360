import React, { useEffect, useState, useCallback } from 'react';
import { useLocation } from 'react-router-dom';
import axios from '../services/api';
import ViewToggle, { useViewMode } from '../components/ViewToggle';
import { formatDate, formatDateTime } from '../utils/dateHelper';
import {
  RiKeyLine, RiAddLine, RiEditLine, RiDeleteBinLine,
  RiSearchLine, RiShareLine,
  RiRefreshLine, RiLockLine, RiDownloadLine,
  RiTimeLine, RiPauseCircleLine, RiStarLine, RiStarFill, RiSpyLine, RiShieldCheckLine,
} from 'react-icons/ri';
import ShareModal from '../components/ShareModal';
import PasswordStrength from '../components/PasswordStrength';
import Toast, { useToast } from '../components/Toast';
import { useShareNotif } from '../context/ShareNotifContext';
import SecretField from '../components/SecretField';
import { generatePassword } from '../utils/secrets';
import CloseButton from '../components/CloseButton';
import { Num, SkelCards } from '../components/Skeleton';
import BreachHint from '../components/BreachHint';
import PasswordHistory from '../components/PasswordHistory';
import TotpCode from '../components/TotpCode';
import TotpSetup from '../components/TotpSetup';
import { useAuth } from '../context/AuthContext';
import { useFavorites, useBreachResults } from '../hooks/useFavorites';
import { runVaultBreachCheck, forgetBreachResult, formatCount } from '../utils/breach';

const API = '/server/cred_360_function';

const FALLBACK_CATEGORIES = [
  { ROWID: 'General',      name: 'General',      color: '#7c3aed' },
  { ROWID: 'Social Media', name: 'Social Media', color: '#2563eb' },
  { ROWID: 'Banking',      name: 'Banking',      color: '#059669' },
  { ROWID: 'Email',        name: 'Email',        color: '#d97706' },
  { ROWID: 'Work',         name: 'Work',         color: '#dc2626' },
  { ROWID: 'Shopping',     name: 'Shopping',     color: '#db2777' },
  { ROWID: 'Other',        name: 'Other',        color: '#65a30d' },
];

const emptyForm = {
  name: '', category: 'General', web_account: '',
  username: '', password: '', url: '', notes: '', folder_id: '',
  expiry_date: '',
};

const PER_PAGE = 8;

const Passwords = () => {
  const { refresh } = useShareNotif();
  const { toasts, removeToast, toast } = useToast();

  // ── Core data ──
  const [passwords, setPasswords]     = useState([]);
  const [pwView, setPwView]             = useViewMode('passwords', 'row'); // 'row' table or 'grid' cards
  const [folders, setFolders]         = useState([]);
  const [categories, setCategories]   = useState(FALLBACK_CATEGORIES);
  const [loading, setLoading]         = useState(true);

  // ── Table controls ──
  const [search, setSearch]   = useState('');
  const [sortBy, setSortBy]   = useState('newest');
  const [listFilter, setListFilter] = useState('all'); // all | favorites | leaked | weak
  const [page, setPage]       = useState(1);

  // ── Modals ──
  const [showModal, setShowModal]         = useState(false);
  const [editItem, setEditItem]           = useState(null);
  const [form, setForm]                   = useState(emptyForm);
  const [saving, setSaving]               = useState(false);
  const [deleteId, setDeleteId]           = useState(null);
  const [sharePassword, setSharePassword] = useState(null);

  // ── Password visibility / copy ──

  // ── Shared tab ──
  const [activeTab, setActiveTab]             = useState('my');
  const [sharedPasswords, setSharedPasswords] = useState([]);
  const [sharedLoading, setSharedLoading]     = useState(false);
  const [sharedFetched, setSharedFetched]     = useState(false); // shared list loads on first visit to the tab
  const [deleteSharedItem, setDeleteSharedItem] = useState(null);

  // ── Favourites (synced to the account) and leaked-password check ──
  const { user } = useAuth();
  const fav = useFavorites();
  const breach = useBreachResults(user?.user_id);
  const leakedCount = (id) => breach?.breached?.[String(id)] || 0;
  const [checkingBreach, setCheckingBreach] = useState(false);

  const toggleFav = async (id) => {
    try { await fav.toggle(id); } catch (e) { toast.error(e.response?.data?.error || 'Could not update favourite'); }
  };

  const checkBreaches = async () => {
    setCheckingBreach(true);
    try {
      const r = await runVaultBreachCheck(user?.user_id);
      const n = Object.keys(r.breached).length;
      if (n) {
        toast.error(`${n} of ${r.checked} passwords were found in data breaches. Change them.`);
        setListFilter('leaked'); setActiveTab('my'); setPage(1);
      } else {
        toast.success(`All ${r.checked} passwords checked. None found in known breaches.`);
      }
    } catch (e) {
      toast.error(e.response?.data?.error || 'Breach check failed');
    } finally {
      setCheckingBreach(false);
    }
  };

  const StarBtn = ({ id, name }) => {
    const on = fav.isFav(id);
    return (
      <button
        type="button"
        className={`fav-star ${on ? 'on' : ''}`}
        onClick={(e) => { e.stopPropagation(); toggleFav(id); }}
        aria-pressed={on}
        aria-label={on ? `Remove ${name} from favourites` : `Add ${name} to favourites`}
        title={on ? 'Remove from favourites' : 'Add to favourites'}
      >
        {on ? <RiStarFill size={16} /> : <RiStarLine size={16} />}
      </button>
    );
  };

  const LeakBadge = ({ id }) => {
    const n = leakedCount(id);
    if (!n) return null;
    return (
      <span className="leak-badge" title={`Found in ${formatCount(n)} data breaches. Change this password.`}>
        <RiSpyLine size={11} aria-hidden="true" /> Leaked
      </span>
    );
  };

  // ── Category helpers ──
  const findCategory = (name) =>
    categories.find(c => c.name === name) || FALLBACK_CATEGORIES[0];

  const CategoryBadge = ({ name }) => {
    const cat   = findCategory(name);
    const color = cat?.color || '#7c3aed';
    return (
      <span className="badge" style={{
        background: color + '22', color,
        border: `1px solid ${color}44`, fontSize: 12,
      }}>
        {name || 'General'}
      </span>
    );
  };

  // ── Fetch categories (separate, lightweight) ──
  const fetchCategories = useCallback(async () => {
    try {
      const res = await axios.get(`${API}/api/categories`);
      if (res.data.success && res.data.data?.length > 0) {
        setCategories(res.data.data);
      }
    } catch {
      // keep FALLBACK_CATEGORIES
    }
  }, []);

  // ── ONE combined fetch for passwords + folders ──
  const fetchData = useCallback(async (fresh) => {
    setLoading(true);
    try {
      const res = await axios.get(`${API}/api/folders-with-passwords`, { fresh: fresh === true });
      if (res.data.success) {
        setPasswords(res.data.passwords || []);
        setFolders(res.data.folders    || []);
      }
    } catch (e) {
      console.log('Fetch error:', e.message);
      toast.error('Failed to load passwords');
    } finally {
      setLoading(false);
    }
  }, []);

  // ── On mount: both fetches fire in parallel ──
  useEffect(() => {
    Promise.all([fetchData(), fetchCategories()]);
  }, [fetchData, fetchCategories]);

  // ── Tab switch ──
  const handleTabChange = async (tab) => {
    setActiveTab(tab);
    if (tab === 'shared' && listFilter === 'leaked') setListFilter('all');
    // the server marks shares as viewed when the list loads; refresh the sidebar dot once that has happened
    if (tab === 'shared') setTimeout(refresh, 1500);
  };

  // ── Export CSV ──
  const exportCSV = async () => {
    if (!window.confirm('The export file will contain your passwords in plain text. Keep it somewhere safe and delete it when you are done. Continue?')) return;
    let secrets = {};
    try {
      const res = await axios.post(`${API}/api/passwords/export`, {});
      secrets = res.data?.secrets || {};
    } catch (e) {
      toast.error('Export failed: ' + (e.response?.data?.error || e.message));
      return;
    }
    const headers = ['Name', 'Category', 'Username', 'Password', 'URL', 'Notes', 'Folder', 'Expiry Date'];
    const rows = passwords.map(p => [
      p.name        || '',
      p.category    || '',
      p.username    || '',
      secrets[p.ROWID] || '',
      p.url         || '',
      p.notes       || '',
      getFolderName(p.folder_id) || '',
      p.expiry_date || '',
    ]);
    const csvContent = [headers, ...rows]
      .map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url  = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href     = url;
    link.download = `cred360-passwords-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    toast.success('Passwords exported successfully!');
  };

  // ── Derived: only root-level passwords (no folder) for My Passwords tab ──
  const myPasswords = passwords.filter(p => !p.folder_id || p.folder_id === '');

  // "All" lists unfiled passwords (folders have their own page); Favourites and Leaked search every password.
  const filtered = (listFilter === 'all' ? myPasswords : passwords)
    .filter(p => listFilter === 'favorites' ? fav.isFav(p.ROWID)
      : listFilter === 'leaked' ? leakedCount(p.ROWID) > 0
      : listFilter === 'weak' ? p.strength === 'weak'
      : true)
    .filter(p =>
      p.name?.toLowerCase().includes(search.toLowerCase())     ||
      p.username?.toLowerCase().includes(search.toLowerCase()) ||
      p.category?.toLowerCase().includes(search.toLowerCase()) ||
      p.url?.toLowerCase().includes(search.toLowerCase())
    )
    .sort((a, b) => {
      const pin = Number(fav.isFav(b.ROWID)) - Number(fav.isFav(a.ROWID)); // favourites first
      if (pin) return pin;
      if (sortBy === 'name')   return (a.name || '').localeCompare(b.name || '');
      if (sortBy === 'newest') return new Date(b.created_time) - new Date(a.created_time);
      if (sortBy === 'oldest') return new Date(a.created_time) - new Date(b.created_time);
      return 0;
    });

  const sharedShown = sharedPasswords
    .filter(p => listFilter !== 'favorites' || fav.isFav(p.password_id))
    .sort((a, b) => Number(fav.isFav(b.password_id)) - Number(fav.isFav(a.password_id)));

  const totalPages = Math.ceil(filtered.length / PER_PAGE);
  const paginated  = filtered.slice((page - 1) * PER_PAGE, page * PER_PAGE);

  // ── Modal helpers ──
  const openAdd = () => {
    setEditItem(null);
    setForm({ ...emptyForm, category: categories[0]?.name || 'General' });
    setShowModal(true);
  };

  // "New password" in the sidebar lands here with { add: true }
  const location = useLocation();
  useEffect(() => {
    if (location.state && location.state.add) {
      openAdd();
      window.history.replaceState({}, '');
    }
    if (location.state && ['leaked', 'weak', 'favorites'].includes(location.state.filter)) {
      setActiveTab('my');
      setListFilter(location.state.filter);
      setPage(1);
      window.history.replaceState({}, '');
    }
    // The Health page's "Fix" lands here with { edit: id }; opened once the list has loaded.
    if (location.state && location.state.edit) {
      setPendingEdit(String(location.state.edit));
      window.history.replaceState({}, '');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);

  const [pendingEdit, setPendingEdit] = useState(null);
  useEffect(() => {
    if (!pendingEdit) return;
    const item = passwords.find(p => String(p.ROWID) === pendingEdit);
    if (item) { setPendingEdit(null); openEdit(item); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingEdit, passwords]);

  const openEditShared = (item) => {
    setEditItem({ ROWID: item.password_id, isShared: true, folder_id: item.folder_id || '' });
    setForm({
      name: item.name || '', category: item.category || categories[0]?.name || 'General',
      web_account: '', username: item.username || '', password: '',
      url: item.url || '', notes: item.notes || '', folder_id: item.folder_id || '', expiry_date: '',
    });
    setShowModal(true);
  };

  const handleDeleteShared = async (item) => {
    try {
      await axios.delete(`${API}/api/passwords/${item.password_id}`);
      setSharedPasswords(prev => prev.filter(p => p.share_id !== item.share_id));
      setDeleteSharedItem(null);
      toast.success('Password deleted');
    } catch (e) {
      toast.error('Delete failed: ' + (e.response?.data?.error || e.message));
    }
  };

  const openEdit = (item) => {
    setEditItem(item);
    setForm({
      name:        item.name        || '',
      category:    item.category    || categories[0]?.name || 'General',
      web_account: item.web_account || '',
      username:    item.username    || '',
      password:    '',
      url:         item.url         || '',
      notes:       item.notes       || '',
      folder_id:   item.folder_id   || '',
      expiry_date: item.expiry_date ? item.expiry_date.split(' ')[0] : '',
    });
    setShowModal(true);
  };

  // ── Save ──
const handleSave = async () => {
    if (!form.name || (!editItem && !form.password)) return toast.error('Name and password are required.');
    setSaving(true);
    const payload = {
      ...form,
      folder_id: editItem?.isShared ? (editItem.folder_id || '') : form.folder_id,
      expiry_date: form.expiry_date
        ? new Date(form.expiry_date).toISOString().slice(0, 19).replace('T', ' ')
        : '',
    };
    try {
      if (editItem) {
        await axios.put(`${API}/api/passwords/${editItem.ROWID}`, payload);
        if (form.password) forgetBreachResult(user?.user_id, String(editItem.ROWID));
        toast.success('Password updated!');
      } else {
        await axios.post(`${API}/api/passwords`, payload);
        toast.success('Password saved!');
      }
      setShowModal(false);
      if (editItem?.isShared) fetchSharedPasswords(); else fetchData();
    } catch (e) {
      toast.error('Save failed: ' + (e.response?.data?.error || e.message));
    } finally {
      setSaving(false);
    }
  };

  // ── Toggle active/inactive ──
  const handleToggleActive = async (item) => {
    try {
      const res = await axios.put(`${API}/api/passwords/${item.ROWID}/toggle-active`);
      const nextActive = res.data?.data?.is_active;
      setPasswords(prev => prev.map(p =>
        String(p.ROWID) === String(item.ROWID) ? { ...p, is_active: nextActive } : p
      ));
      toast.success(nextActive ? 'Password activated' : 'Password deactivated — existing shares are now blocked');
    } catch (e) {
      toast.error('Failed to toggle status: ' + (e.response?.data?.error || e.message));
    }
  };

  // ── Delete ──
  const handleDelete = async (id) => {
    try {
      await axios.delete(`${API}/api/passwords/${id}`);
      setDeleteId(null);
      // optimistic: remove from state instantly, no refetch needed
      setPasswords(prev => prev.filter(p => String(p.ROWID) !== String(id)));
      toast.success('Password deleted');
    } catch (e) {
      toast.error('Delete failed: ' + e.message);
    }
  };

  const getFolderName = (id) => {
    if (!id || id === '') return '—';
    const f = folders.find(f => String(f.ROWID) === String(id));
    return f ? f.name : '—';
  };

  const SharedByCell = ({ name, image }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
    {image ? (
      <img
        src={`${API}/api/profile/image/${image}`}
        alt={name}
        style={{ width: 22, height: 22, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
        onError={e => { e.target.style.display = 'none'; }}
      />
    ) : (
      <div style={{
        width: 22, height: 22, borderRadius: '50%', flexShrink: 0,
        background: 'var(--primary-light)', color: 'var(--primary)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontSize: 10, fontWeight: 700,
      }}>
        {(name || '?').charAt(0).toUpperCase()}
      </div>
    )}
    <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{name || 'Unknown'}</span>
  </div>
);

  const renderExpiryBadge = (expiry_date) => {
    if (!expiry_date) return <span className="td-muted">—</span>;
    const diff = Math.ceil(
      (new Date(expiry_date.replace(' ', 'T') + 'Z') - new Date()) / 86_400_000
    );
    if (diff <= 0)  return <span className="badge badge-danger">Expired</span>;
    if (diff <= 7)  return <span className="badge badge-warning">{diff}d left</span>;
    if (diff <= 30) return <span className="badge badge-info">{diff}d left</span>;
    return (
      <span className="badge" style={{ background: 'var(--bg-tertiary)', color: 'var(--text-muted)' }}>
        {formatDate(expiry_date)}
      </span>
    );
  };

  // ── Shared passwords ──
  const fetchSharedPasswords = useCallback(async () => {
    setSharedLoading(true);
    try {
      const res = await axios.get(`${API}/api/shares/received`);
      if (res.data.success) setSharedPasswords(res.data.data || []);
    } catch (e) {
      console.log('Shared fetch error:', e.message);
    } finally {
      setSharedLoading(false);
      setSharedFetched(true);
    }
  }, []);

  useEffect(() => {
    if (activeTab === 'shared') fetchSharedPasswords();
  }, [activeTab, fetchSharedPasswords]);

  // ─────────────────────────────────────────────────────────────────────────────
  return (
    <div>
      <Toast toasts={toasts} removeToast={removeToast} />

      {/* ── Header ── */}
      <div className="page-header flex-between">
        <div>
          <h1 className="page-title">Passwords</h1>
          <p className="page-subtitle"><Num loading={loading}>{myPasswords.length}</Num> passwords stored securely</p>
        </div>
        <div className="flex gap-8">
          <button className="btn btn-secondary" onClick={() => fetchData(true)} title="Refresh">
            <RiRefreshLine size={16} />
          </button>
          <button className="btn btn-secondary" onClick={checkBreaches} disabled={checkingBreach}
            title="Check your passwords against known data breaches">
            <RiShieldCheckLine size={16} /> {checkingBreach ? 'Checking…' : 'Check for leaks'}
          </button>
          <button className="btn btn-secondary" onClick={exportCSV}>
            <RiDownloadLine size={16} /> Export CSV
          </button>
          <button className="btn btn-primary" onClick={openAdd}>
            <RiAddLine size={16} /> Add Password
          </button>
        </div>
      </div>

      {/* ── Tabs ── */}
      <div className="pw-tabs">
        <button
          className={`pw-tab ${activeTab === 'my' ? 'active' : ''}`}
          onClick={() => setActiveTab('my')}
        >
          <RiKeyLine size={15} /> My Passwords
          <span className="pw-tab-count"><Num loading={loading}>{myPasswords.length}</Num></span>
        </button>
        <button
          className={`pw-tab ${activeTab === 'shared' ? 'active' : ''}`}
          onClick={() => handleTabChange('shared')}
        >
          <RiShareLine size={15} /> Shared With Me
          {(sharedFetched || sharedLoading) && <span className="pw-tab-count"><Num loading={sharedLoading}>{sharedPasswords.length}</Num></span>}
        </button>
      </div>

      {/* ── My Passwords Tab ── */}
      {activeTab === 'my' && (
        <div className="card">
          <div className="table-toolbar">
            <div className="search-box">
              <RiSearchLine size={16} className="search-icon" />
              <input
                type="text"
                placeholder="Search passwords..."
                value={search}
                onChange={e => { setSearch(e.target.value); setPage(1); }}
                className="search-input"
              />
            </div>
            <div className="flex gap-8">
              <select className="filter-select" value={listFilter} aria-label="Show"
                onChange={e => { setListFilter(e.target.value); setPage(1); }}>
                <option value="all">All passwords</option>
                <option value="favorites">Favourites ({passwords.filter(p => fav.isFav(p.ROWID)).length})</option>
                <option value="leaked">Leaked ({passwords.filter(p => leakedCount(p.ROWID)).length})</option>
                <option value="weak">Weak ({passwords.filter(p => p.strength === 'weak').length})</option>
              </select>
              <select className="filter-select" value={sortBy} onChange={e => setSortBy(e.target.value)}>
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
                <option value="name">A - Z</option>
              </select>
              <ViewToggle value={pwView} onChange={setPwView} />
            </div>
          </div>

          {loading ? (
            pwView === 'grid' ? <SkelCards count={4} /> : (
            <div className="table-loading">
              {[...Array(5)].map((_, i) => <div key={i} className="skeleton-row" />)}
            </div>
            )
          ) : paginated.length === 0 ? (
            <div className="empty-state">
              <RiKeyLine size={40} />
              <p>{search ? 'No passwords match your search'
                : listFilter === 'favorites' ? 'No favourites yet. Click the star next to a password to add it.'
                : listFilter === 'leaked' ? (breach ? 'None of your passwords were found in known breaches.' : 'Run "Check for leaks" to look for leaked passwords.')
                : listFilter === 'weak' ? 'No weak passwords. Nice work.'
                : 'No passwords yet — add your first one'}</p>
            </div>
          ) : (
            pwView === 'grid' ? (
              <div className="vc-grid">
                {paginated.map((item) => {
                  const isActive = item.is_active !== false && item.is_active !== 'false';
                  return (
                    <div key={item.ROWID} className={`vc-card ${!isActive ? 'inactive' : ''}`}>
                      <div className="vc-head">
                        <div className="vc-ico"><RiLockLine size={18} /></div>
                        <div className="vc-title">
                          <div className="vc-name">{item.name} <LeakBadge id={item.ROWID} /></div>
                          <div className="vc-sub">{item.username || '—'}</div>
                        </div>
                        <CategoryBadge name={item.category} />
                        <StarBtn id={item.ROWID} name={item.name} />
                      </div>
                      <div className="vc-body">
                        <div className="vc-row">
                          <span className="vc-label">Password</span>
                          <span className="vc-val pw-field">
                            <SecretField passwordId={item.ROWID} onError={toast.error} />
                            {item.has_totp && <TotpCode passwordId={item.ROWID} onError={toast.error} />}
                          </span>
                        </div>
                        <div className="vc-row">
                          <span className="vc-label">URL</span>
                          <span className="vc-val">
                            {item.url ? (
                              <a href={item.url.startsWith('http') ? item.url : `https://${item.url}`} target="_blank" rel="noreferrer" className="td-link">
                                {item.url.replace(/^https?:\/\//, '').slice(0, 24)}
                              </a>
                            ) : '—'}
                          </span>
                        </div>
                        <div className="vc-row"><span className="vc-label">Folder</span><span className="vc-val">{getFolderName(item.folder_id)}</span></div>
                        <div className="vc-row">
                          <span className="vc-label">Created</span>
                          <span className="vc-val">{item.created_time ? formatDate(item.created_time) : '—'}</span>
                        </div>
                        <div className="vc-row"><span className="vc-label">Expiry</span><span className="vc-val">{renderExpiryBadge(item.expiry_date)}</span></div>
                      </div>
                      <div className="vc-foot split">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <label className="form-check form-switch" style={{ margin: 0, display: 'flex', alignItems: 'center' }}>
                            <input className="form-check-input" type="checkbox" role="switch" checked={isActive}
                              onChange={() => handleToggleActive(item)} style={{ cursor: 'pointer' }} />
                          </label>
                          {!isActive && (
                            <span className="badge badge-danger" style={{ fontSize: 10, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                              <RiPauseCircleLine size={11} /> Inactive
                            </span>
                          )}
                        </div>
                        <div className="flex gap-8">
                          <button className="icon-btn" onClick={() => openEdit(item)} title="Edit"><RiEditLine size={15} /></button>
                          <button className="icon-btn danger" onClick={() => setDeleteId(item.ROWID)} title="Delete"><RiDeleteBinLine size={15} /></button>
                          <button className="icon-btn success" onClick={() => setSharePassword(item)} title="Share"><RiShareLine size={15} /></button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Category</th>
                    <th>Username</th>
                    <th>Password</th>
                    <th>URL</th>
                    <th>Folder</th>
                    <th>Created</th>
                    <th>Expiry</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {paginated.map((item) => {
                    const isActive = item.is_active !== false && item.is_active !== 'false';
                    return (
                    <tr key={item.ROWID} style={!isActive ? { opacity: 0.55 } : {}}>
                      <td className="td-bold">
                        <div className="flex gap-8" style={{ alignItems: 'center' }}>
                          <StarBtn id={item.ROWID} name={item.name} />
                          <div className="pw-icon"><RiLockLine size={14} /></div>
                          {item.name}
                          <LeakBadge id={item.ROWID} />
                        </div>
                      </td>
                      <td><CategoryBadge name={item.category} /></td>
                      <td className="td-muted">{item.username || '—'}</td>
                      <td>
                        <SecretField passwordId={item.ROWID} onError={toast.error} />
                            {item.has_totp && <TotpCode passwordId={item.ROWID} onError={toast.error} />}
                      </td>
                      <td className="td-muted">
                        {item.url ? (
                          <a
                            href={item.url.startsWith('http') ? item.url : `https://${item.url}`}
                            target="_blank" rel="noreferrer" className="td-link"
                          >
                            {item.url.replace(/^https?:\/\//, '').slice(0, 20)}
                          </a>
                        ) : '—'}
                      </td>
                      <td className="td-muted">{getFolderName(item.folder_id)}</td>
                      <td className="td-muted">
                        {item.created_time ? formatDate(item.created_time) : '—'}
                      </td>
                      <td>{renderExpiryBadge(item.expiry_date)}</td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <label className="form-check form-switch" style={{ margin: 0, display: 'flex', alignItems: 'center' }}>
                            <input
                              className="form-check-input"
                              type="checkbox"
                              role="switch"
                              checked={isActive}
                              onChange={() => handleToggleActive(item)}
                              style={{ cursor: 'pointer' }}
                            />
                          </label>
                          {!isActive && (
                            <span className="badge badge-danger" style={{ fontSize: 10, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                              <RiPauseCircleLine size={11} /> Inactive
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        <div className="flex gap-8">
                          <button className="icon-btn" onClick={() => openEdit(item)} title="Edit">
                            <RiEditLine size={15} />
                          </button>
                          <button className="icon-btn danger" onClick={() => setDeleteId(item.ROWID)} title="Delete">
                            <RiDeleteBinLine size={15} />
                          </button>
                          <button className="icon-btn success" onClick={() => setSharePassword(item)} title="Share">
                            <RiShareLine size={15} />
                          </button>
                        </div>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            )
          )}
          {totalPages > 1 && (
            <div className="pagination">
              <button className="page-btn" disabled={page === 1} onClick={() => setPage(p => p - 1)}>
                Previous
              </button>
              {[...Array(totalPages)].map((_, i) => (
                <button key={i}
                  className={`page-btn ${page === i + 1 ? 'active' : ''}`}
                  onClick={() => setPage(i + 1)}>
                  {i + 1}
                </button>
              ))}
              <button className="page-btn" disabled={page === totalPages} onClick={() => setPage(p => p + 1)}>
                Next
              </button>
            </div>
          )}
        </div>
      )}
      {/* ── Shared With Me Tab ── */}
      {activeTab === 'shared' && (
        <div className="card">
          <div className="table-toolbar">
            <div className="search-box">
              <RiSearchLine size={16} className="search-icon" />
              <input
                type="text"
                placeholder="Search shared passwords..."
                className="search-input"
              />
            </div>
            <div className="flex gap-8">
              <select className="filter-select" value={listFilter} aria-label="Show" onChange={e => setListFilter(e.target.value)}>
                <option value="all">All shared</option>
                <option value="favorites">Favourites ({sharedPasswords.filter(p => fav.isFav(p.password_id)).length})</option>
              </select>
              <ViewToggle value={pwView} onChange={setPwView} />
              <button className="btn btn-secondary" onClick={fetchSharedPasswords}>
                <RiRefreshLine size={16} />
              </button>
            </div>
          </div>

          {sharedLoading ? (
            pwView === 'grid' ? <SkelCards count={3} /> : (
            <div className="table-loading">
              {[...Array(3)].map((_, i) => <div key={i} className="skeleton-row" />)}
            </div>
            )
          ) : sharedShown.length === 0 ? (
            <div className="empty-state">
              <RiShareLine size={40} />
              <p>{listFilter === 'favorites' && sharedPasswords.length ? 'No favourites among shared passwords yet' : 'No passwords shared with you yet'}</p>
            </div>
          ) : (
            pwView === 'grid' ? (
              <div className="vc-grid">
                {sharedShown.map((item) => {
                  const inactive = item.is_active === false;
                  return (
                    <div key={item.share_id} className={`vc-card ${inactive ? 'inactive' : ''}`}>
                      <div className="vc-head">
                        <div className="vc-ico"><RiLockLine size={18} /></div>
                        <div className="vc-title">
                          <div className="vc-name">{item.name}</div>
                          <div className="vc-sub"><SharedByCell name={item.shared_by_name} image={item.shared_by_image} /></div>
                        </div>
                        <CategoryBadge name={item.category} />
                        {!inactive && <StarBtn id={item.password_id} name={item.name} />}
                      </div>
                      <div className="vc-body">
                        <div className="vc-row">
                          <span className="vc-label">Username</span>
                          <span className="vc-val">{inactive ? <span className="blurred-field">••••••••</span> : (item.username || '—')}</span>
                        </div>
                        <div className="vc-row">
                          <span className="vc-label">Password</span>
                          {inactive ? (
                            <span className="vc-val pw-field"><span className="pw-value blurred-field">••••••••</span></span>
                          ) : (
                            <span className="vc-val"><SecretField passwordId={item.password_id} size={13} onError={toast.error} />{item.has_totp && <TotpCode passwordId={item.password_id} onError={toast.error} />}</span>
                          )}
                        </div>
                        <div className="vc-row">
                          <span className="vc-label">URL</span>
                          <span className="vc-val">
                            {inactive || !item.url ? '—' : (
                              <a href={item.url} target="_blank" rel="noreferrer" className="td-link">
                                {item.url.replace(/^https?:\/\//, '').slice(0, 24)}
                              </a>
                            )}
                          </span>
                        </div>
                        <div className="vc-row">
                          <span className="vc-label">Expires</span>
                          <span className="vc-val">
                            {inactive ? (
                              <span className="badge badge-danger" style={{ fontSize: 10, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                                <RiPauseCircleLine size={11} /> Deactivated by owner
                              </span>
                            ) : (
                              <span className={`badge ${item.expiry ? 'badge-warning' : 'badge-success'}`} style={{ fontSize: 11 }}>
                                {item.expiry ? formatDateTime(item.expiry) : 'Never'}
                              </span>
                            )}
                          </span>
                        </div>
                      </div>
                      <div className="vc-foot">
                        {inactive ? (
                          <span className="td-muted" style={{ fontSize: 11 }}>—</span>
                        ) : (
                          <>
                            {(item.permissions || []).includes('edit') && (
                              <button className="icon-btn" onClick={() => openEditShared(item)} title="Edit"><RiEditLine size={14} /></button>
                            )}
                            {(item.permissions || []).includes('delete') && (
                              <button className="icon-btn danger" onClick={() => setDeleteSharedItem(item)} title="Delete"><RiDeleteBinLine size={14} /></button>
                            )}
                            {!(item.permissions || []).includes('edit') && !(item.permissions || []).includes('delete') && (
                              <span className="td-muted" style={{ fontSize: 11 }}>View only</span>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Category</th>
                    <th>Shared By</th>
                    <th>Username</th>
                    <th>Password</th>
                    <th>URL</th>
                    <th>Expires</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {sharedShown.map((item) => {
                    const inactive = item.is_active === false;
                    return (
                    <tr key={item.share_id} className={inactive ? 'row-deactivated' : ''}>
                      <td>
                        <div className="flex gap-8" style={{ alignItems: 'center' }}>
                          {inactive ? <span className="fav-star-spacer" /> : <StarBtn id={item.password_id} name={item.name} />}
                          <div className="pw-icon"><RiLockLine size={13} /></div>
                          <span className="td-bold">{item.name}</span>
                        </div>
                      </td>
                      <td><CategoryBadge name={item.category} /></td>
                      <td><SharedByCell name={item.shared_by_name} image={item.shared_by_image} /></td>
                      <td className="td-muted">
                        {inactive ? <span className="blurred-field">••••••••</span> : (item.username || '—')}
                      </td>
                      <td>
                        {inactive ? (
                          <div className="pw-field">
                            <span className="pw-value blurred-field">••••••••</span>
                          </div>
                        ) : (
                          <div className="pw-field">
                            <SecretField passwordId={item.password_id} size={13} onError={toast.error} />
                            {item.has_totp && <TotpCode passwordId={item.password_id} onError={toast.error} />}
                          </div>
                        )}
                      </td>
                      <td className="td-muted">
                        {inactive ? '—' : (
                          item.url
                            ? <a href={item.url} target="_blank" rel="noreferrer" className="td-link">
                                {item.url.replace(/^https?:\/\//, '').slice(0, 22)}
                              </a>
                            : '—'
                        )}
                      </td>
                      <td>
                        {inactive ? (
                          <span className="badge badge-danger" style={{ fontSize: 10, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                            <RiPauseCircleLine size={11} /> Deactivated by owner
                          </span>
                        ) : (
                          <span className={`badge ${item.expiry ? 'badge-warning' : 'badge-success'}`}
                            style={{ fontSize: 11 }}>
                            {item.expiry ? formatDateTime(item.expiry) : 'Never'}
                          </span>
                        )}
                      </td>
                      <td>
                        {inactive ? (
                          <span className="td-muted" style={{ fontSize: 11 }}>—</span>
                        ) : (
                          <div className="flex gap-8">
                            {(item.permissions || []).includes('edit') && (
                              <button className="icon-btn" onClick={() => openEditShared(item)} title="Edit">
                                <RiEditLine size={14} />
                              </button>
                            )}
                            {(item.permissions || []).includes('delete') && (
                              <button className="icon-btn danger" onClick={() => setDeleteSharedItem(item)} title="Delete">
                                <RiDeleteBinLine size={14} />
                              </button>
                            )}
                            {!(item.permissions || []).includes('edit') && !(item.permissions || []).includes('delete') && (
                              <span className="td-muted" style={{ fontSize: 11 }}>View only</span>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            )
          )}
        </div>
      )}

      {/* ── Add / Edit Modal ── */}
      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">
                {editItem ? (editItem.isShared ? 'Edit Shared Password' : 'Edit Password') : 'Add Password'}
              </h2>
              <CloseButton onClick={() => setShowModal(false)} />
            </div>
            <div className="modal-body">
              <div className="form-grid">

                <div className="form-group">
                  <label className="form-label">Name *</label>
                  <input className="form-input" placeholder="e.g. Gmail account"
                    value={form.name}
                    onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
                </div>

                <div className="form-group">
                  <label className="form-label">Category</label>
                  <select className="form-input" value={form.category}
                    onChange={e => setForm(f => ({ ...f, category: e.target.value }))}>
                    {categories.map(c => (
                      <option key={c.ROWID} value={c.name}>{c.name}</option>
                    ))}
                  </select>
                  {(() => {
                    const cat = findCategory(form.category);
                    return cat ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
                        <span style={{
                          width: 10, height: 10, borderRadius: '50%',
                          background: cat.color || '#7c3aed', display: 'inline-block',
                        }} />
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{cat.name}</span>
                      </div>
                    ) : null;
                  })()}
                </div>

                {/* <div className="form-group">
                  <label className="form-label">Web Account</label>
                  <input className="form-input" placeholder="e.g. google.com"
                    value={form.web_account}
                    onChange={e => setForm(f => ({ ...f, web_account: e.target.value }))} />
                </div> */}

                {!editItem?.isShared && (
                  <div className="form-group">
                    <label className="form-label">Folder</label>
                    <select className="form-input" value={form.folder_id}
                      onChange={e => setForm(f => ({ ...f, folder_id: e.target.value }))}>
                      <option value="">No folder</option>
                      {folders.map(f => (
                        <option key={f.ROWID} value={f.ROWID}>{f.name}</option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="form-group">
                  <label className="form-label">Username</label>
                  <input className="form-input" placeholder="Username or email"
                    value={form.username}
                    onChange={e => setForm(f => ({ ...f, username: e.target.value }))} />
                </div>

                <div className="form-group">
                  <label className="form-label">Password {editItem ? '' : '*'}</label>
                  <div className="pw-gen-row">
                    <input className="form-input" type="text" autoComplete="new-password" spellCheck={false}
                      placeholder={editItem ? 'Leave blank to keep the current password' : 'Enter or generate password'}
                      value={form.password}
                      onChange={e => setForm(f => ({ ...f, password: e.target.value }))} />
                    <button className="btn btn-secondary pw-gen-btn" type="button"
                      onClick={() => setForm(f => ({ ...f, password: generatePassword(16) }))}
                      title="Generate strong password">
                      Generate
                    </button>
                  </div>
                  <PasswordStrength password={form.password} />
                  <BreachHint password={form.password} />
                </div>

                <div className="form-group form-full">
                  <label className="form-label">URL</label>
                  <input className="form-input" placeholder="https://example.com"
                    value={form.url}
                    onChange={e => setForm(f => ({ ...f, url: e.target.value }))} />
                </div>

                <div className="form-group form-full">
                  <label className="form-label">
                    <RiTimeLine size={13} style={{ marginRight: 4, verticalAlign: 'middle' }} />
                    Password Expiry Date (optional)
                  </label>
                  <input className="form-input" type="date"
                    min={new Date().toISOString().split('T')[0]}
                    value={form.expiry_date || ''}
                    onChange={e => setForm(f => ({ ...f, expiry_date: e.target.value }))} />
                  <span style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4, display: 'block' }}>
                    You'll receive email reminders 7 days and 1 day before expiry
                  </span>
                </div>

                <div className="form-group form-full">
                  <label className="form-label">Notes</label>
                  <textarea className="form-input" rows={3} placeholder="Optional notes..."
                    value={form.notes}
                    onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} />
                </div>

                {editItem && !editItem.isShared && (
                  <TotpSetup
                    passwordId={String(editItem.ROWID)}
                    hasTotp={!!editItem.has_totp}
                    onError={(m) => toast.error(m)}
                    onSuccess={(m) => toast.success(m)}
                    onChange={(has) => {
                      setEditItem(it => ({ ...it, has_totp: has }));
                      setPasswords(prev => prev.map(p => (String(p.ROWID) === String(editItem.ROWID) ? { ...p, has_totp: has } : p)));
                    }}
                  />
                )}

                {editItem && (
                  <PasswordHistory
                    passwordId={String(editItem.ROWID)}
                    onError={(m) => toast.error(m)}
                    onRestored={() => {
                      forgetBreachResult(user?.user_id, String(editItem.ROWID));
                      toast.success('Earlier version restored');
                      setShowModal(false);
                      if (editItem.isShared) fetchSharedPasswords(); else fetchData();
                    }}
                  />
                )}

              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setShowModal(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
                {saving ? 'Saving...' : editItem ? 'Update' : 'Save Password'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Delete Confirm ── */}
      {deleteId && (
        <div className="modal-overlay" onClick={() => setDeleteId(null)}>
          <div className="modal modal-sm" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">Delete Password</h2>
              <CloseButton onClick={() => setDeleteId(null)} />
            </div>
            <div className="modal-body">
              <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                Are you sure you want to delete this password? This action cannot be undone.
              </p>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setDeleteId(null)}>Cancel</button>
              <button className="btn btn-danger" onClick={() => handleDelete(deleteId)}>Delete</button>
            </div>
          </div>
        </div>
      )}

      {deleteSharedItem && (
        <div className="modal-overlay" onClick={() => setDeleteSharedItem(null)}>
          <div className="modal modal-sm" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">Delete Shared Password</h2>
              <CloseButton onClick={() => setDeleteSharedItem(null)} />
            </div>
            <div className="modal-body">
              <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>
                You have delete access on "{deleteSharedItem.name}". Deleting removes it for the owner too — this cannot be undone.
              </p>
            </div>
            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setDeleteSharedItem(null)}>Cancel</button>
              <button className="btn btn-danger" onClick={() => handleDeleteShared(deleteSharedItem)}>Delete</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Share Modal ── */}
      {sharePassword && (
        <ShareModal
          password={sharePassword}
          onClose={() => setSharePassword(null)}
        />
      )}
    </div>
  );
};

export default Passwords;