import React, { useEffect, useRef } from 'react';
import { NavLink, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useShareNotif } from '../context/ShareNotifContext';

import {
  RiDashboardLine,
  RiFolderLine,
  RiKeyLine,
  RiTeamLine,
  RiUserLine,
  RiSettings3Line,
  RiShareLine,
  RiHistoryLine,
  RiPriceTag3Line,
  RiGlobalLine,
  RiLogoutBoxLine,
  RiAddLine,
  RiChat3Line,
  RiBookOpenLine,
  RiHeartPulseLine, RiTimerLine, RiStackLine,
} from 'react-icons/ri';

import KeyShareLogo from './KeyShareLogo';
import useChatUnread from '../utils/useChatUnread';

const Sidebar = ({
  collapsed,
  mobileOpen,
  onOverlayClick,
  onMenuClick,
}) => {
  const { user, logout } = useAuth();
  const { passwords, folders } = useShareNotif();
  const chatUnread = useChatUnread(user?.user_id);

  const menuItems = [
    { path: '/', icon: <RiDashboardLine size={18} />, label: 'Dashboard' },
    { path: '/folders', icon: <RiFolderLine size={18} />, label: 'Folders', dot: folders > 0 },
    { path: '/passwords', icon: <RiKeyLine size={18} />, label: 'Passwords', dot: passwords > 0 },
    { path: '/credentials', icon: <RiStackLine size={18} />, label: 'Credential Sets' },
    { path: '/categories', icon: <RiPriceTag3Line size={18} />, label: 'Categories' },
    { path: '/health', icon: <RiHeartPulseLine size={18} />, label: 'Vault Health' },
    { path: '/shares', icon: <RiShareLine size={18} />, label: 'Share Manager' },
    { path: '/access', icon: <RiTimerLine size={18} />, label: 'Temporary Access' },
    { path: '/external-users', icon: <RiGlobalLine size={18} />, label: 'External Users' },
    { path: '/activity', icon: <RiHistoryLine size={18} />, label: 'Activity Logs' },
    { path: '/users', icon: <RiUserLine size={18} />, label: 'Users' },
    { path: '/teams', icon: <RiTeamLine size={18} />, label: 'Teams' },
    { path: '/chat', icon: <RiChat3Line size={18} />, label: 'Quick Chat', count: chatUnread },
  ];

  const getRole = () => user?.role_details?.role_name || 'Employee';

  const getInitials = () => {
    if (!user) return 'U';
    return (user.first_name || user.email_id || 'U')
      .charAt(0)
      .toUpperCase();
  };

  const sidebarClass = [
    'sidebar',
    collapsed ? 'collapsed' : '',
    mobileOpen ? 'mobile-open' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const handleMenuClick = () => {
    if (mobileOpen) {
      onMenuClick?.();
    }
  };

  const renderItem = (item) => {
    const link = (
      <NavLink
        to={item.path}
        end={item.path === '/'}
        className={({ isActive }) =>
          `sidebar-item ${isActive ? 'active' : ''}`
        }
        onClick={handleMenuClick}
        data-label={item.label}
        aria-label={item.label}
      >
        <span
          className="sidebar-item-icon"
          style={{ position: 'relative' }}
        >
          {item.icon}

          {(item.dot || item.count > 0) && (
            <span
              style={{
                position: 'absolute',
                top: -3,
                right: -3,
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: 'var(--danger)',
                border: '1.5px solid var(--bg-primary)',
              }}
            />
          )}
        </span>

        <span className="sidebar-item-label">
          {item.label}
        </span>
        {item.count > 0 && (
          <span className="sidebar-count" aria-label={`${item.count} unread`}>{item.count > 99 ? '99+' : item.count}</span>
        )}
      </NavLink>
    );

    return <React.Fragment key={item.path}>{link}</React.Fragment>;
  };

  // Scrolling with the mouse over the sidebar must never scroll the page behind it. The wheel still
  // scrolls the sidebar's own menu when that is taller than the screen.
  const asideRef = useRef(null);
  useEffect(() => {
    const el = asideRef.current;
    if (!el) return undefined;
    const onWheel = (e) => {
      if (e.ctrlKey) return; // pinch / ctrl+wheel zoom
      for (let n = e.target; n && n !== el.parentNode; n = n.parentElement) {
        const oy = getComputedStyle(n).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) {
          const canDown = n.scrollTop + n.clientHeight < n.scrollHeight - 1;
          const canUp = n.scrollTop > 0;
          if ((e.deltaY > 0 && canDown) || (e.deltaY < 0 && canUp)) return; // let the menu scroll itself
          break;
        }
        if (n === el) break;
      }
      e.preventDefault();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  return (
    <>
      <div
        className={`sidebar-overlay ${mobileOpen ? 'visible' : ''}`}
        onClick={onOverlayClick}
      />

      <aside className={sidebarClass} ref={asideRef}>
        <div className="sidebar-logo">
          <div className="sidebar-logo-icon">
            <KeyShareLogo size={32} className="sidebar-logo-img" />
          </div>

          <span className="sidebar-logo-text">
            CRED 360
          </span>
        </div>

        <Link to="/passwords" state={{ add: true }} className="sidebar-compose" onClick={handleMenuClick} aria-label="New password">
          <RiAddLine size={22} />
          <span className="sidebar-compose-label">New password</span>
        </Link>

        <nav className="sidebar-nav">
          {menuItems.map(renderItem)}

          <div className="sidebar-divider" role="separator" />

          {renderItem({
            path: '/settings',
            icon: <RiSettings3Line size={18} />,
            label: 'Settings',
          })}
          {renderItem({ path: '/guide', icon: <RiBookOpenLine size={18} />, label: 'User Guide' })}
        </nav>

        <div className="sidebar-footer">
          <button className="sidebar-logout" onClick={logout} title="Log out" aria-label="Log out">
            <RiLogoutBoxLine size={18} />
          </button>
          <div className="sidebar-user-info">
            <div
              className="user-avatar"
              style={{
                width: 30,
                height: 30,
                fontSize: 12,
                flexShrink: 0,
              }}
            >
              {getInitials()}
            </div>

            <div className="sidebar-user-text">
              <div className="sidebar-user-name">
                {user?.first_name || 'User'}
              </div>

              <div className="sidebar-user-role">
                {getRole()}
              </div>
            </div>
          </div>
        </div>
      </aside>
    </>
  );
};

export default Sidebar;