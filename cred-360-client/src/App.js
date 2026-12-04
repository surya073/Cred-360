import React, { useState, useEffect, Suspense, lazy } from 'react';
import { HashRouter, Routes, Route, Navigate, Outlet, useLocation } from 'react-router-dom';
import { ThemeProvider } from './context/ThemeContext';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ProfileProvider } from './context/ProfileContext';
import { ShareNotifProvider } from './context/ShareNotifContext';
import { NavbarProvider } from './context/NavbarContext';
import { NotificationProvider } from './context/NotificationContext';
import { TimezoneProvider, useTimeZone } from './context/TimezoneContext';
import useEscapeClose from './utils/useEscapeClose';

import Navbar from './components/Navbar';
import Sidebar from './components/Sidebar';
import KeyShareLogo from './components/KeyShareLogo';
import AppTour from './components/AppTour';
import IdleLogout from './components/IdleLogout';

import './styles/theme.css';
import './styles/layout.css';
import './styles/navbar.css';
import './styles/sidebar.css';
import './styles/dashboard.css';
import './styles/table.css';
import './styles/forms.css';
import './styles/modal.css';
import './styles/settings.css';
import './styles/responsive.css';
import './styles/auth.css';
import './styles/polish.css';
import './styles/glass.css';
import './styles/nexus-dashboard.css';
import './styles/shell-nexus.css';
import './styles/unified.css';
import './styles/toast.css';
import './styles/datatable.css';
import './styles/premium.css';
import './styles/chat.css';
import './styles/chat-extras.css';
import { initSlidingTabs } from './utils/slidingTabs';
import './styles/notifications.css';
import './styles/users-roles.css';
import './styles/claude-theme.css';
import './styles/palettes.css';
import './styles/slider-tabs.css';
import './styles/sidebar-gmail.css';
import './styles/tones.css';
import './styles/quick-chat.css';
import './styles/tour.css';
import './styles/close-button.css';
import './styles/notif-drawer.css';
import './styles/vault-extras.css';
import './styles/skeletons.css';

initSlidingTabs();

// Route-level code splitting: each page loads on demand
// After a deploy, an open tab still references the previous build's chunk file names, so the
// first visit to a not-yet-loaded page fails (ChunkLoadError) and renders blank. Reload once to
// pick up the new build; the session flag stops a reload loop if the chunk is genuinely missing.
const lazyPage = (load) => lazy(() => load().then((m) => {
  try { sessionStorage.removeItem('chunk-reload'); } catch (e) { /* storage blocked */ }
  return m;
}).catch((err) => {
  let reloaded = false;
  try { reloaded = sessionStorage.getItem('chunk-reload') === '1'; } catch (e) { /* storage blocked */ }
  if (!reloaded && /Loading (CSS )?chunk|ChunkLoadError/i.test(String(err && (err.name + ' ' + err.message)))) {
    try { sessionStorage.setItem('chunk-reload', '1'); } catch (e) { /* storage blocked */ }
    window.location.reload();
    return new Promise(() => {}); // keep the Suspense fallback up while the page reloads
  }
  throw err;
}));

const Dashboard = lazyPage(() => import('./pages/Dashboard'));
const Passwords = lazyPage(() => import('./pages/Passwords'));
const Folders = lazyPage(() => import('./pages/Folders'));
const Users = lazyPage(() => import('./pages/Users'));
const Teams = lazyPage(() => import('./pages/Teams'));
const Settings = lazyPage(() => import('./pages/Settings'));
const PublicShare = lazyPage(() => import('./pages/PublicShare'));
const Login = lazyPage(() => import('./pages/Login'));
const ShareManager = lazyPage(() => import('./pages/ShareManager'));
const ActivityLogs = lazyPage(() => import('./pages/ActivityLogs'));
const Categories = lazyPage(() => import('./pages/Categories'));
const ExternalUsers = lazyPage(() => import('./pages/ExternalUsers'));
const QuickChat = lazyPage(() => import('./pages/QuickChat'));
const UserGuide = lazyPage(() => import('./pages/UserGuide'));
const BugReports = lazyPage(() => import('./pages/BugReports'));
const AccessRequests = lazyPage(() => import('./pages/AccessRequests'));
const VaultHealth = lazyPage(() => import('./pages/VaultHealth'));
const CredentialSets = lazyPage(() => import('./pages/CredentialSets'));

// One persistent shell: Sidebar/Navbar stay mounted across navigation (no refetch / re-init);
// only the page area is keyed by path so it re-plays its enter animation.
const AppLayout = ({ collapsed, mobileOpen, onToggle, onOverlayClick, onMenuClick, loading }) => {
  const { pathname } = useLocation();
  return (
    <div className="app-container">
      <Sidebar
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        onOverlayClick={onOverlayClick}
        onMenuClick={onMenuClick}
      />
      <div className={`main-wrapper ${collapsed ? 'sidebar-collapsed' : ''}`}>
        <Navbar
          collapsed={collapsed}
          onToggleSidebar={onToggle}
        />
        <main key={pathname} className="main-content page-enter">
          {loading && <div className="top-progress" />}
          {/* Each page is its own chunk, so the first load only ships what is needed */}
          <Suspense fallback={<div className="top-progress" />}>
            <Outlet />
          </Suspense>
        </main>
      </div>
    </div>
  );
};

const AuthenticatedRoutes = () => {
  useEscapeClose();
  const { user, loading } = useAuth();
  const { timeZone } = useTimeZone();
  // Gmail-style: icon rail by default on desktop (opens on hover); the menu button pins it open.
  const [collapsed, setCollapsed]   = useState(() => {
    try { return localStorage.getItem('sidebarCollapsed') !== 'false'; } catch { return true; }
  });
  useEffect(() => {
    try { localStorage.setItem('sidebarCollapsed', String(collapsed)); } catch { /* ignore */ }
  }, [collapsed]);
  const [mobileOpen, setMobileOpen] = useState(false);

  const isMobile = () => window.innerWidth <= 768;

  const handleToggle = () => {
    if (isMobile()) {
      setMobileOpen(prev => !prev);
    } else {
      setCollapsed(prev => !prev);
    }
  };

  useEffect(() => {
    const handleResize = () => {
      if (!isMobile()) setMobileOpen(false);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const layoutProps = {
  collapsed,
  mobileOpen,loading,
  onToggle: handleToggle,
  onOverlayClick: () => setMobileOpen(false),
  onMenuClick: () => setMobileOpen(false),
};

  if (loading) {
    return (
      <div className="preloader">
        <div>
          <KeyShareLogo size={76} className="preloader-logo" />
        </div>
        <div className="preloader-brand">CRED 360</div>
        <div className="preloader-sub">Secure Password Management</div>
        <div className="preloader-bar-wrap">
          <div className="preloader-bar" />
        </div>
        <div className="preloader-text">Loading...</div>
      </div>
    );
  }

  // Not signed in → embedded Catalyst sign-in widget (no redirect to hosted page)
  if (!user) return <Suspense fallback={null}><Login /></Suspense>;

  return (
    // keyed by time zone so every page re-renders its dates when the zone changes
    <NotificationProvider user={user}>
    <AppTour user={user} />
    <IdleLogout />
    <Routes key={timeZone}>
      <Route element={<AppLayout {...layoutProps} />}>
        <Route path="/" element={<Dashboard />} />
        <Route path="/passwords" element={<Passwords />} />
        <Route path="/folders" element={<Folders />} />
        <Route path="/shares" element={<ShareManager />} />
        <Route path="/users" element={<Users />} />
        <Route path="/teams" element={<Teams />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/activity" element={<ActivityLogs />} />
        <Route path="/categories" element={<Categories />} />
        <Route path="/external-users" element={<ExternalUsers />} />
        <Route path="/chat" element={<QuickChat />} />
        <Route path="/guide" element={<UserGuide />} />
        <Route path="/bugs" element={<BugReports />} />
        <Route path="/access" element={<AccessRequests />} />
        <Route path="/health" element={<VaultHealth />} />
        <Route path="/credentials" element={<CredentialSets />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </NotificationProvider>
  );
};

function App() {
  return (
    <ThemeProvider>
     <TimezoneProvider>
      <HashRouter>
        <Routes>
          <Route path="/share/:token" element={<Suspense fallback={null}><PublicShare /></Suspense>} />
          <Route path="/*" element={
            <AuthProvider>
              <ProfileProvider>
                <NavbarProvider>
                  <ShareNotifProvider>
                    <AuthenticatedRoutes />
                  </ShareNotifProvider>
                </NavbarProvider>
              </ProfileProvider>
            </AuthProvider>
          } />
        </Routes>
      </HashRouter>
     </TimezoneProvider>
    </ThemeProvider>
  );
}

export default App;