import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { RiCloseLine, RiArrowLeftSLine, RiArrowRightSLine } from 'react-icons/ri';
import KeyShareLogo from './KeyShareLogo';

// Guided product tour. Starts once per user on the Dashboard; replay it from the account menu or
// the User Guide with startTour(). Steps whose target is missing or hidden (role, mobile layout,
// empty dashboard) are skipped, so one list works for every role and screen size.

const START_EVENT = 'cred360:start-tour';
export const startTour = () => window.dispatchEvent(new Event(START_EVENT));

const doneKey = (userId) => `cred360.tourDone.${userId || 'anon'}`;
const side = (label) => `.sidebar-item[aria-label="${label}"]`;

const STEPS = [
  { title: 'Welcome to CRED 360', body: 'A quick look around: where your passwords live, how sharing works, and where to find help. It takes about a minute.' },
  { target: '.sidebar-compose', title: 'Add a password', body: 'Save a new login from anywhere. Secrets are encrypted on the server and only revealed one at a time.' },
  { target: side('Passwords'), title: 'Passwords', body: 'Your vault. Search, filter by strength or category, reveal, copy and share entries.' },
  { target: side('Folders'), title: 'Folders', body: 'Group passwords into folders and share a whole folder with a user or team in one go.' },
  { target: side('Categories'), title: 'Categories', body: 'Tag entries (Dev, Cloud, Design...) so they are easy to filter.' },
  { target: side('Share Manager'), title: 'Share Manager', body: 'Every share you have given out, with its permissions and expiry. Revoke access here.' },
  { target: side('External Users'), title: 'External sharing', body: 'Share with people outside the company using a link plus a one-time passphrase. Links always expire.' },
  { target: side('Teams'), title: 'Teams', body: 'Share with a whole team at once. Team members also get a team chat.' },
  { target: side('Users'), title: 'Users', body: 'Invite people and manage their roles.', admin: true },
  { target: side('Quick Chat'), title: 'Quick Chat', body: 'Message teammates and teams directly.' },
  { target: side('Activity Logs'), title: 'Activity Logs', body: 'An audit trail of who viewed, changed or shared what.' },
  { target: '.navbar-search-pill', title: 'Search everything', body: 'Find passwords, folders, teams and people. Shortcut: Ctrl + K.' },
  { target: '.notif-btn-wrap', title: 'Notifications', body: 'Shares, team changes and expiry alerts arrive here in real time.' },
  { target: '.theme-switch', title: 'Light or dark', body: 'Switch the theme whenever you like.' },
  { route: '/', target: '.nx-chips', title: 'At a glance', body: 'Counts for your shares, teams, folders and users. Click any of them to drill in.' },
  { route: '/', target: '.nx-right', title: 'Vault health', body: 'Your password strength score and recent entries. Replace weak ones to raise it.' },
  { target: '.user-avatar-wrap', title: 'Your account', body: 'Profile, settings and logout. You can replay this tour from here at any time.' },
  { target: side('User Guide'), title: 'Need more help?', body: 'The User Guide explains every feature in detail.' },
  { title: "You're all set", body: 'Start by adding your first password, or explore at your own pace.', last: true },
];

const PAD = 6;       // spotlight padding around the target
const GAP = 14;      // distance between spotlight and card
const CARD_W = 340;
const MARGIN = 12;   // keep the card this far from the viewport edge

const visibleRect = (el) => {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return null;
  if (r.right < 0 || r.left > window.innerWidth) return null; // off-canvas (e.g. closed mobile sidebar)
  const s = getComputedStyle(el);
  if (s.visibility === 'hidden' || s.display === 'none' || +s.opacity === 0) return null;
  return r;
};

// Padded spotlight box, kept 3px inside the viewport so the ring never gets cut off at an edge.
const spotStyle = (rect) => {
  const left = Math.max(3, rect.left - PAD);
  const top = Math.max(3, rect.top - PAD);
  const right = Math.min(window.innerWidth - 3, rect.right + PAD);
  const bottom = Math.min(window.innerHeight - 3, rect.bottom + PAD);
  return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
};

// Pick the side with the most room, then clamp into the viewport.
const placeCard = (rect, cardH) => {
  const vw = window.innerWidth, vh = window.innerHeight;
  const w = Math.min(CARD_W, vw - MARGIN * 2);
  if (!rect) return { left: (vw - w) / 2, top: Math.max(MARGIN, (vh - cardH) / 2), width: w, placement: 'center' };
  const room = {
    right: vw - rect.right, left: rect.left, bottom: vh - rect.bottom, top: rect.top,
  };
  let placement;
  if (room.right >= w + GAP + PAD + MARGIN) placement = 'right';
  else if (room.bottom >= cardH + GAP + PAD + MARGIN) placement = 'bottom';
  else if (room.top >= cardH + GAP + PAD + MARGIN) placement = 'top';
  else if (room.left >= w + GAP + PAD + MARGIN) placement = 'left';
  else placement = 'bottom';
  let left, top;
  if (placement === 'right') { left = rect.right + PAD + GAP; top = rect.top + rect.height / 2 - cardH / 2; }
  if (placement === 'left') { left = rect.left - PAD - GAP - w; top = rect.top + rect.height / 2 - cardH / 2; }
  if (placement === 'bottom') { top = rect.bottom + PAD + GAP; left = rect.left + rect.width / 2 - w / 2; }
  if (placement === 'top') { top = rect.top - PAD - GAP - cardH; left = rect.left + rect.width / 2 - w / 2; }
  left = Math.min(Math.max(MARGIN, left), vw - w - MARGIN);
  top = Math.min(Math.max(MARGIN, top), vh - cardH - MARGIN);
  return { left, top, width: w, placement };
};

const AppTour = ({ user }) => {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState(null);
  const [cardH, setCardH] = useState(180);
  const cardRef = useRef(null);
  const dirRef = useRef(1);

  const isAdmin = /admin/i.test(user?.role_details?.role_name || '');
  const steps = useMemo(() => STEPS.filter((s) => !s.admin || isAdmin), [isAdmin]);

  const finish = useCallback(() => {
    setOpen(false);
    try { localStorage.setItem(doneKey(user?.user_id), '1'); } catch { /* storage blocked */ }
  }, [user?.user_id]);

  const begin = useCallback(() => { dirRef.current = 1; setIndex(0); setOpen(true); }, []);

  // Manual start (account menu, User Guide)
  useEffect(() => {
    window.addEventListener(START_EVENT, begin);
    return () => window.removeEventListener(START_EVENT, begin);
  }, [begin]);

  // First visit: start once the Dashboard has had a moment to render.
  useEffect(() => {
    if (!user || pathname !== '/') return undefined;
    let done = false;
    try { done = localStorage.getItem(doneKey(user.user_id)) === '1'; } catch { done = true; }
    if (done) return undefined;
    const t = setTimeout(begin, 1200);
    return () => clearTimeout(t);
  }, [user, pathname, begin]);

  const step = steps[index];
  const targetEl = useCallback(() => {
    if (!step?.target) return null;
    if (step.route && step.route !== pathname) return null;
    return document.querySelector(step.target);
  }, [step, pathname]);

  // Skip steps whose target is not on screen, in the direction the user is moving.
  useLayoutEffect(() => {
    if (!open || !step) return;
    if (!step.target) { setRect(null); return; }
    const el = targetEl();
    if (!el || !visibleRect(el)) {
      const next = index + dirRef.current;
      if (next >= 0 && next < steps.length) setIndex(next);
      else if (next >= steps.length) finish();
      else { dirRef.current = 1; setIndex(index + 1); }
      return;
    }
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    setRect(visibleRect(el));
  }, [open, index, step, steps.length, targetEl, finish]);

  // Follow the target while it moves (scroll, resize, sidebar hover-expand).
  useEffect(() => {
    if (!open || !step?.target) return undefined;
    let raf;
    const tick = () => {
      const r = visibleRect(targetEl());
      if (r) {
        setRect((prev) => (prev && Math.abs(prev.left - r.left) < 0.5 && Math.abs(prev.top - r.top) < 0.5
          && Math.abs(prev.width - r.width) < 0.5 && Math.abs(prev.height - r.height) < 0.5 ? prev : r));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [open, step, targetEl]);

  useLayoutEffect(() => {
    if (open && cardRef.current) setCardH(cardRef.current.offsetHeight);
  }, [open, index, rect]);

  const go = useCallback((d) => {
    dirRef.current = d;
    setIndex((i) => {
      const n = i + d;
      if (n >= steps.length) { finish(); return i; }
      return Math.max(0, n);
    });
  }, [steps.length, finish]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); finish(); }
      else if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); go(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, go, finish]);

  useEffect(() => { if (open) cardRef.current?.focus({ preventScroll: true }); }, [open, index]);

  if (!open || !step) return null;

  const pos = placeCard(step.target ? rect : null, cardH);
  // Progress counts only the steps that can actually show, so "3 of 12" is honest.
  const shown = steps.filter((s) => s === step || !s.target
    || ((!s.route || s.route === pathname) && visibleRect(document.querySelector(s.target))));
  const shownIdx = Math.max(0, shown.indexOf(step));
  const isFirst = index === 0;
  const isLast = step.last || index === steps.length - 1;

  return createPortal(
    <div className="tour-root" role="dialog" aria-modal="true" aria-labelledby="tour-title">
      {step.target && rect ? (
        <div className="tour-spot" style={spotStyle(rect)} />
      ) : (
        <div className="tour-dim" />
      )}
      {/* Clicks outside the card do nothing, so the tour isn't lost by accident */}
      <div className="tour-block" />

      <div
        ref={cardRef}
        tabIndex={-1}
        className={`tour-card tour-${pos.placement}`}
        style={{ left: pos.left, top: pos.top, width: pos.width }}
      >
        <button className="tour-x" onClick={finish} aria-label="Close tour"><RiCloseLine size={18} /></button>
        {!step.target && <div className="tour-logo"><KeyShareLogo size={40} /></div>}
        <div className="tour-step">Step {shownIdx + 1} of {shown.length}</div>
        <h3 id="tour-title" className="tour-title">{step.title}</h3>
        <p className="tour-body">{step.body}</p>
        <div className="tour-bar"><span style={{ width: `${((shownIdx + 1) / shown.length) * 100}%` }} /></div>
        <div className="tour-actions">
          {!isLast ? <button className="tour-skip" onClick={finish}>Skip tour</button> : <span />}
          <div className="tour-nav">
            {!isFirst && (
              <button className="tour-btn ghost" onClick={() => go(-1)}><RiArrowLeftSLine size={18} /> Back</button>
            )}
            <button className="tour-btn primary" onClick={() => (isLast ? finish() : go(1))}>
              {isLast ? 'Get started' : isFirst ? "Let's go" : 'Next'} {!isLast && <RiArrowRightSLine size={18} />}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default AppTour;
