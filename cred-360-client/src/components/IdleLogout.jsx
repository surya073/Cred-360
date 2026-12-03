import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RiTimerLine } from 'react-icons/ri';
import { useAuth } from '../context/AuthContext';

// Signs the user out after an hour with no activity, with a one-minute warning first.
// Activity in any open tab keeps every tab signed in (shared through localStorage), and signing
// out in one tab signs out the others. A computer waking from sleep past the limit signs out at once.

export const IDLE_MINUTES = 60;
const IDLE_MS = IDLE_MINUTES * 60 * 1000;
const WARN_MS = 60 * 1000;
const LAST_KEY = 'cred360.lastActivity';
const OUT_KEY = 'cred360.idleSignedOut';
export const IDLE_NOTICE_KEY = 'cred360.idleNotice';
const ACTIVITY = ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart', 'scroll'];

const readLast = () => { try { return Number(localStorage.getItem(LAST_KEY)) || 0; } catch { return 0; } };
const writeLast = (t) => { try { localStorage.setItem(LAST_KEY, String(t)); } catch { /* storage blocked */ } };

const IdleLogout = () => {
  const { logout } = useAuth();
  const lastRef = useRef(Date.now());
  const warnRef = useRef(false);
  const doneRef = useRef(false);
  const [secondsLeft, setSecondsLeft] = useState(null); // null = no warning showing
  const stayRef = useRef(null);

  const signOut = useCallback((broadcast = true) => {
    if (doneRef.current) return;
    doneRef.current = true;
    try { sessionStorage.setItem(IDLE_NOTICE_KEY, '1'); } catch { /* ignore */ }
    if (broadcast) { try { localStorage.setItem(OUT_KEY, String(Date.now())); } catch { /* ignore */ } }
    try { logout(); } catch { window.location.reload(); } // no Catalyst SDK (local preview)
  }, [logout]);

  const stay = useCallback(() => {
    const t = Date.now();
    lastRef.current = t;
    writeLast(t);
    warnRef.current = false;
    setSecondsLeft(null);
  }, []);

  useEffect(() => {
    const start = Date.now();
    lastRef.current = start;
    writeLast(start);

    let lastWrite = start;
    const onActivity = (e) => {
      if (warnRef.current) return; // during the warning only the button counts
      // Browsers fire a zero-distance mousemove when the page changes under a resting cursor; not activity.
      if (e.type === 'mousemove' && !e.movementX && !e.movementY) return;
      const t = Date.now();
      lastRef.current = t;
      if (t - lastWrite > 5000) { lastWrite = t; writeLast(t); }
    };
    const onStorage = (e) => {
      if (e.key === LAST_KEY) {
        const t = Number(e.newValue) || 0;
        if (t > lastRef.current && t <= Date.now() + 5000) {
          lastRef.current = t;
          if (warnRef.current) { warnRef.current = false; setSecondsLeft(null); } // "Stay" clicked in another tab
        }
      } else if (e.key === OUT_KEY && e.newValue) {
        signOut(false);
      }
    };
    const tick = () => {
      const now = Date.now();
      // A timestamp from the future (clock changed, or another tab's clock is ahead) never delays sign-out.
      const stored = readLast();
      const last = Math.min(now, Math.max(lastRef.current, stored <= now ? stored : 0));
      lastRef.current = last;
      const idle = now - last;
      if (idle >= IDLE_MS) { signOut(); return; }
      if (idle >= IDLE_MS - WARN_MS) {
        warnRef.current = true;
        setSecondsLeft(Math.max(1, Math.ceil((IDLE_MS - idle) / 1000)));
      } else if (warnRef.current) {
        warnRef.current = false;
        setSecondsLeft(null);
      }
    };

    ACTIVITY.forEach((ev) => window.addEventListener(ev, onActivity, { passive: true, capture: true }));
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', tick);
    const iv = setInterval(tick, 1000);
    return () => {
      ACTIVITY.forEach((ev) => window.removeEventListener(ev, onActivity, { capture: true }));
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', tick);
      clearInterval(iv);
    };
  }, [signOut]);

  useEffect(() => { if (secondsLeft != null) stayRef.current?.focus(); }, [secondsLeft != null]); // eslint-disable-line react-hooks/exhaustive-deps

  if (secondsLeft == null) return null;
  return createPortal(
    <div className="idle-overlay" role="alertdialog" aria-modal="true" aria-labelledby="idle-title" aria-describedby="idle-text">
      <div className="idle-card">
        <span className="idle-icon" aria-hidden="true"><RiTimerLine size={26} /></span>
        <h2 id="idle-title" className="idle-title">Are you still there?</h2>
        <p id="idle-text" className="idle-text">
          You have been inactive for almost {IDLE_MINUTES} minutes. For your security you will be signed out in
        </p>
        <div className="idle-count" aria-live="polite">{secondsLeft}s</div>
        <div className="idle-actions">
          <button type="button" className="btn btn-secondary" onClick={() => signOut()}>Sign out now</button>
          <button type="button" ref={stayRef} className="btn btn-primary" onClick={stay}>Stay signed in</button>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default IdleLogout;
