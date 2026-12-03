import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import Toast, { useToast } from '../components/Toast';
import axios from '../services/api';
import {
  RiUserLine, RiPaletteLine, RiShieldLine,
  RiSaveLine, RiMoonLine, RiSunLine,
  RiCheckLine, RiCameraLine, RiUploadLine,
  RiGlobalLine, RiMapPinTimeLine, RiMailLine, RiLockPasswordLine,
  RiShieldCheckLine, RiComputerLine, RiLogoutBoxRLine, RiUserStarLine,
  RiImageAddLine, RiSearchLine
} from 'react-icons/ri';
import { useTimeZone } from '../context/TimezoneContext';
import {
  DEFAULT_TIMEZONE, listTimeZones, offsetLabel, formatDate, formatTime, formatDateTime
} from '../utils/dateHelper';
import {
  FaChrome, FaEdge, FaFirefox, FaSafari, FaOpera, FaGlobe
} from 'react-icons/fa';
import ImageCropper from '../components/ImageCropper';
import { useProfile } from '../context/ProfileContext';
import '../styles/settings-redesign.css';


const API = '/server/cred_360_function';

const Settings = () => {
  const { user } = useAuth();
  const { toasts, removeToast, toast } = useToast();
  const fileInputRef = useRef(null);
  const { theme, toggleTheme, palette, setPalette, palettes, font, setFont, fonts } = useTheme();
  const { timeZone, setTimeZone } = useTimeZone();
  const [activeTab, setActiveTab]     = useState('profile');
  const [tzSearch, setTzSearch] = useState('');
  const [now, setNow] = useState(() => new Date());
  const zones = React.useMemo(() => listTimeZones(), []);
  const deviceTz = React.useMemo(() => {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { return null; }
  }, []);

  // live clock for the Region preview
  useEffect(() => {
    if (activeTab !== 'region') return undefined;
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  const applyTimeZone = (tz, label) => {
    setTimeZone(tz);
    toast.success(`Time zone set to ${label || tz.replace(/_/g, ' ')}`);
  };

  const visibleZones = zones.filter(z =>
    !tzSearch || z.label.toLowerCase().includes(tzSearch.toLowerCase()));
  const zonesByRegion = visibleZones.reduce((acc, z) => {
    (acc[z.region] = acc[z.region] || []).push(z);
    return acc;
  }, {});


  const [username, setUsername]      = useState(user?.first_name || '');
  const [saving, setSaving]           = useState(false);
  const [profileImage, setProfileImage] = useState(null);
  const [imageFileId, setImageFileId]   = useState(null);
  const [uploading, setUploading]       = useState(false);
  const [previewUrl, setPreviewUrl]     = useState(null);

  const { updateProfileImage } = useProfile();
  const [cropSrc, setCropSrc] = useState(null);
  const [showCropper, setShowCropper] = useState(false);

  const getBrowser = () => {
  const ua = navigator.userAgent;
  if (ua.includes('Edg/'))     return { icon: <FaEdge size={12} />,    name: 'Edge'    };
  if (ua.includes('OPR/'))     return { icon: <FaOpera size={12} />,   name: 'Opera'   };
  if (ua.includes('Chrome/'))  return { icon: <FaChrome size={12} />,  name: 'Chrome'  };
  if (ua.includes('Firefox/')) return { icon: <FaFirefox size={12} />, name: 'Firefox' };
  if (ua.includes('Safari/'))  return { icon: <FaSafari size={12} />,  name: 'Safari'  };
  return { icon: <FaGlobe size={12} />, name: 'Browser' };
};



const isDirty = username !== (user?.first_name || '');

  useEffect(() => {
    fetchProfileInfo();
  }, []);

  const fetchProfileInfo = async () => {
    try {
      const res = await axios.get(`${API}/api/profile/info`);
      if (res.data.success && res.data.profileImage) {
        setImageFileId(res.data.profileImage);
        setPreviewUrl(`${API}/api/profile/image/${res.data.profileImage}`);
      }
    } catch(e) {
      console.log('Profile info error:', e.message);
    }
  };

  const handleSaveProfile = async () => {
  if (!username.trim()) return toast.error('Username cannot be empty.');
  setSaving(true);
  try {
    await axios.put(`${API}/api/profile/update`, { name: username }); // ← actually save
    toast.success('Profile updated successfully!');
  } catch(e) {
    toast.error('Failed to update profile.');
  } finally {
    setSaving(false);
  }
};

  const handleImageSelect = (e) => {
  const file = e.target.files[0];
  if (!file) return;

  if (file.size > 5 * 1024 * 1024) {
    return toast.error('Image must be under 5MB.');
  }

  const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  if (!allowedTypes.includes(file.type)) {
    return toast.error('Only JPG, PNG, WEBP or GIF allowed.');
  }

  const reader = new FileReader();
  reader.onload = () => {
    setCropSrc(reader.result);
    setShowCropper(true);
  };
  reader.readAsDataURL(file);
  e.target.value = '';
};

  const uploadImage = async (blob) => {
  setShowCropper(false);
  setUploading(true);
  try {
    const file = new File([blob], 'profile.jpg', { type: 'image/jpeg' });
    const localUrl = URL.createObjectURL(blob);
    setPreviewUrl(localUrl);

    const formData = new FormData();
    formData.append('file', file);

    const res = await axios.post(`${API}/api/profile/upload`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });

    if (res.data.success) {
      const imgUrl = `${API}/api/profile/image/${res.data.fileId}`;
      setImageFileId(res.data.fileId);
      setPreviewUrl(imgUrl);
      updateProfileImage(imgUrl);
      toast.success('Profile image updated!');
    } else {
      toast.error('Upload failed. Try again.');
    }
  } catch(e) {
    toast.error('Upload failed: ' + e.message);
  } finally {
    setUploading(false);
  }
};

  const tabs = [
    { id: 'profile',    label: 'Profile',    icon: <RiUserLine size={16} />    },
    { id: 'appearance', label: 'Appearance', icon: <RiPaletteLine size={16} /> },
    { id: 'region',     label: 'Region & Time', icon: <RiGlobalLine size={16} /> },
    { id: 'security',  label: 'Security',   icon: <RiShieldLine size={16} />  },
  ];

  const getInitial = () =>
    (user?.first_name || user?.email_id || 'U').charAt(0).toUpperCase();


  const [resetting, setResetting] = useState(false);

const handleResetPassword = async () => {
  setResetting(true);
  try {
    const res = await axios.post(`${API}/api/auth/reset-password`);
    if (res.data.success) {
      toast.success('Password reset email sent! Check your inbox.');
    }
  } catch(e) {
    toast.error('Failed to send reset email. Try again.');
  } finally {
    setResetting(false);
  }
};

const handleLogout = () => {
  const auth = window.catalyst.auth;
  auth.signOut(window.location.origin + "/app/index.html");
};

  const roleName = user?.role_details?.role_name || 'Employee';
  const fullName = [user?.first_name, user?.last_name].filter(Boolean).join(' ') || 'Your account';
  const paletteName = palettes.find(p => p.id === palette)?.name || '';
  const browser = getBrowser();

  const sections = {
    profile:    { title: 'Profile',       desc: 'Your name, photo and contact details' },
    appearance: { title: 'Appearance',    desc: 'Theme, colours and font' },
    region:     { title: 'Region & Time', desc: 'Time zone used across the app' },
    security:   { title: 'Security',      desc: 'Password, role and session' },
  };

  return (
    <div className="stg">
      <Toast toasts={toasts} removeToast={removeToast} />

      {/* ── Hero ── */}
      <header className="st-hero">
        <svg className="st-wave st-wave-1" viewBox="0 0 1200 120" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 60 C150 10 300 110 450 60 S750 10 900 60 S1050 110 1200 60 V120 H0 Z" />
        </svg>
        <svg className="st-wave st-wave-2" viewBox="0 0 1200 120" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 70 C150 110 300 20 450 70 S750 110 900 70 S1050 20 1200 70 V120 H0 Z" />
        </svg>

        <div className="st-hero-main">
          <div className="st-avatar-wrap">
            <div className="st-avatar">
              {previewUrl ? <img src={previewUrl} alt="Profile" /> : getInitial()}
            </div>
            <button className="st-avatar-btn" onClick={() => fileInputRef.current?.click()} disabled={uploading}
              title="Change profile photo" aria-label="Change profile photo">
              {uploading ? <RiUploadLine size={15} /> : <RiCameraLine size={15} />}
            </button>
            <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif"
              style={{ display: 'none' }} onChange={handleImageSelect} />
          </div>

          <div className="st-hero-text">
            <div className="st-eyebrow">Account settings</div>
            <h1 className="st-name">{fullName}</h1>
            <div className="st-email"><RiMailLine size={14} /> {user?.email_id}</div>
            <div className="st-chips">
              <span className="st-chip st-chip-accent"><RiUserStarLine size={13} /> {roleName}</span>
              <span className="st-chip"><RiMapPinTimeLine size={13} /> {timeZone.replace(/_/g, ' ')} · {offsetLabel(timeZone, now)}</span>
              <span className="st-chip"><RiPaletteLine size={13} /> {paletteName}</span>
            </div>
          </div>
        </div>
      </header>

      <div className="st-body">
        {/* ── Navigation ── */}
        <nav className="st-nav" aria-label="Settings sections">
          {tabs.map(tab => (
            <button key={tab.id} className={`st-nav-item ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => setActiveTab(tab.id)} aria-current={activeTab === tab.id ? 'page' : undefined}>
              <span className="st-nav-icon">{tab.icon}</span>
              <span className="st-nav-text">
                <b>{sections[tab.id].title}</b>
                <small>{sections[tab.id].desc}</small>
              </span>
            </button>
          ))}
        </nav>

        {/* ── Panel ── */}
        <section className="st-panel" key={activeTab}>
          <div className="st-panel-head">
            <h2>{sections[activeTab].title}</h2>
            <p>{sections[activeTab].desc}</p>
          </div>

          {activeTab === 'profile' && (
            <>
              <div className="st-row">
                <div className="st-row-info">
                  <div className="st-row-title">Profile photo</div>
                  <div className="st-row-sub">JPG, PNG, WEBP or GIF · up to 5 MB. You can crop it after choosing.</div>
                </div>
                <button className="btn btn-secondary" onClick={() => fileInputRef.current?.click()} disabled={uploading}>
                  <RiImageAddLine size={15} /> {uploading ? 'Uploading…' : 'Upload new photo'}
                </button>
              </div>

              <div className="st-grid">
                <div className="st-field">
                  <label className="form-label" htmlFor="st-name">Display name</label>
                  <input id="st-name" className="form-input" value={username}
                    onChange={e => setUsername(e.target.value)} placeholder="Your display name" />
                  <span className="st-hint">Shown to teammates in shares, teams and chat.</span>
                </div>
                <div className="st-field">
                  <label className="form-label" htmlFor="st-email">Email address</label>
                  <input id="st-email" className="form-input" value={user?.email_id || ''} disabled />
                  <span className="st-hint">Email cannot be changed here.</span>
                </div>
                <div className="st-field">
                  <label className="form-label" htmlFor="st-role">Role</label>
                  <input id="st-role" className="form-input" value={roleName} disabled />
                  <span className="st-hint">Assigned by an administrator.</span>
                </div>
              </div>

              <div className="st-savebar">
                <span className={`st-dirty ${isDirty ? 'on' : ''}`}>{isDirty ? 'You have unsaved changes' : 'All changes saved'}</span>
                <button className="btn btn-primary" onClick={handleSaveProfile} disabled={saving || !isDirty}>
                  <RiSaveLine size={15} /> {saving ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </>
          )}

          {activeTab === 'appearance' && (
            <>
              <div className="st-label">Mode</div>
              <div className="st-mode" role="radiogroup" aria-label="Theme mode">
                <button role="radio" aria-checked={theme === 'light'} className={theme === 'light' ? 'active' : ''}
                  onClick={() => theme === 'dark' && toggleTheme()}>
                  <RiSunLine size={18} /> Light
                </button>
                <button role="radio" aria-checked={theme === 'dark'} className={theme === 'dark' ? 'active' : ''}
                  onClick={() => theme === 'light' && toggleTheme()}>
                  <RiMoonLine size={18} /> Dark
                </button>
              </div>

              <div className="st-label">Colour theme</div>
              <div className="st-pal-grid">
                {palettes.map(p => (
                  <button key={p.id} type="button" className={`st-pal ${palette === p.id ? 'active' : ''}`}
                    onClick={() => setPalette(p.id)} aria-pressed={palette === p.id}>
                    <span className="st-pal-prev" style={{ background: p.swatch[0] }}>
                      <i className="st-pal-side" style={{ background: p.swatch[1] }} />
                      <i className="st-pal-bar" style={{ background: p.swatch[1] }} />
                      <i className="st-pal-btn" style={{ background: p.swatch[2] }} />
                      <i className="st-pal-line" style={{ background: p.swatch[2] }} />
                      {palette === p.id && <span className="st-pal-check"><RiCheckLine size={13} /></span>}
                    </span>
                    <span className="st-pal-name">{p.name}</span>
                    <span className="st-pal-style">{p.style}</span>
                  </button>
                ))}
              </div>

              <div className="st-label">Font</div>
              <div className="st-font">
                <select className="form-input" value={font} onChange={e => setFont(e.target.value)} aria-label="Font">
                  <option value="">Theme default</option>
                  {fonts.map(f => <option key={f} value={f}>{f}</option>)}
                </select>
                <div className="st-font-sample">
                  <b>Aa</b> The quick brown fox jumps over the lazy dog — 0123456789
                </div>
              </div>
            </>
          )}

          {activeTab === 'region' && (
            <>
              <div className="st-tz-card">
                <div className="st-tz-icon"><RiMapPinTimeLine size={26} /></div>
                <div className="st-tz-body">
                  <div className="st-tz-label">Current time zone</div>
                  <div className="st-tz-zone">{timeZone.replace(/_/g, ' ')} <span>{offsetLabel(timeZone, now)}</span></div>
                </div>
                <div className="st-tz-clock">
                  <div className="st-tz-time">{formatTime(now)}</div>
                  <div className="st-tz-date">{formatDate(now)}</div>
                </div>
              </div>

              <div className="st-quick">
                <button className={`st-pill ${timeZone === DEFAULT_TIMEZONE ? 'active' : ''}`}
                  onClick={() => applyTimeZone(DEFAULT_TIMEZONE, 'India Standard Time')}>India (IST)</button>
                {deviceTz && !['Asia/Kolkata', 'Asia/Calcutta'].includes(deviceTz) && (
                  <button className={`st-pill ${timeZone === deviceTz ? 'active' : ''}`} onClick={() => applyTimeZone(deviceTz)}>
                    <RiComputerLine size={13} /> This device ({deviceTz.replace(/_/g, ' ')})
                  </button>
                )}
                <button className={`st-pill ${timeZone === 'UTC' ? 'active' : ''}`} onClick={() => applyTimeZone('UTC', 'UTC')}>
                  <RiGlobalLine size={13} /> UTC
                </button>
              </div>

              <div className="st-label">Choose any time zone in the world</div>
              <div className="st-search">
                <RiSearchLine size={16} />
                <input className="form-input" placeholder="Search city or region… e.g. London, Tokyo"
                  value={tzSearch} onChange={e => setTzSearch(e.target.value)} />
              </div>
              <div className="st-tz-list">
                {Object.keys(zonesByRegion).length === 0 && <div className="st-empty">No time zone matches “{tzSearch}”</div>}
                {Object.entries(zonesByRegion).map(([region, list]) => (
                  <div key={region} className="st-tz-group">
                    <div className="st-tz-group-title">{region}</div>
                    <div className="st-tz-items">
                      {list.map(z => (
                        <button key={z.value} className={`st-tz-item ${timeZone === z.value ? 'active' : ''}`}
                          onClick={() => applyTimeZone(z.value)}>
                          <span>{z.label}</span>
                          {timeZone === z.value && <RiCheckLine size={15} />}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <p className="st-note">
                Every date and time in CRED 360 — tables, activity logs, shares, notifications and date filters — is shown in this zone.
                The default is India Standard Time. This preference is saved on this browser.
              </p>
            </>
          )}

          {activeTab === 'security' && (
            <>
              <div className="st-row">
                <span className="st-row-icon tone-blue"><RiLockPasswordLine size={18} /></span>
                <div className="st-row-info">
                  <div className="st-row-title">Change password</div>
                  <div className="st-row-sub">A password reset link will be sent to {user?.email_id}</div>
                </div>
                <button className="btn btn-secondary" onClick={handleResetPassword} disabled={resetting}>
                  {resetting ? 'Sending…' : 'Send reset link'}
                </button>
              </div>

              <div className="st-row">
                <span className="st-row-icon tone-violet"><RiUserStarLine size={18} /></span>
                <div className="st-row-info">
                  <div className="st-row-title">Account role</div>
                  <div className="st-row-sub">Your current role in CRED 360</div>
                </div>
                <span className="st-badge tone-blue">{roleName}</span>
              </div>

              <div className="st-row">
                <span className="st-row-icon tone-green"><RiShieldCheckLine size={18} /></span>
                <div className="st-row-info">
                  <div className="st-row-title">Two-factor authentication</div>
                  <div className="st-row-sub">Managed by Zoho Catalyst Authentication</div>
                </div>
                <span className="st-badge tone-green">Enabled</span>
              </div>

              <div className="st-row">
                <span className="st-row-icon tone-sky"><RiComputerLine size={18} /></span>
                <div className="st-row-info">
                  <div className="st-row-title">Active session</div>
                  <div className="st-row-sub">
                    Signed in as {user?.email_id}
                    <span className="st-session">{browser.icon} {browser.name} · {formatDateTime(new Date())}</span>
                  </div>
                </div>
                <span className="st-badge tone-green">This device</span>
              </div>

              <div className="st-danger">
                <div>
                  <div className="st-row-title">Sign out</div>
                  <div className="st-row-sub">End your session on this browser. You will need to sign in again.</div>
                </div>
                <button className="btn btn-danger" onClick={handleLogout}><RiLogoutBoxRLine size={15} /> Log out</button>
              </div>
            </>
          )}
        </section>
      </div>

      {showCropper && cropSrc && (
        <ImageCropper
          imageSrc={cropSrc}
          onCropDone={(blob) => uploadImage(blob)}
          onCancel={() => { setShowCropper(false); setCropSrc(null); }}
        />
      )}
    </div>
  );
};

export default Settings;
