import React, { Suspense, lazy, useEffect, useState } from 'react';
import { FiLock, FiShield, FiUsers, FiLink, FiActivity, FiArrowLeft } from 'react-icons/fi';
import KeyShareLogo from '../components/KeyShareLogo';
import { useTheme } from '../context/ThemeContext';
import { IDLE_MINUTES, IDLE_NOTICE_KEY } from '../components/IdleLogout';
import '../styles/login-redesign.css';

// Where Catalyst sends the user after a successful sign-in (legacy web client hosting)
const LOGIN_REDIRECT = window.location.origin + '/app/index.html';
const CONTAINER_ID   = 'login-container';

// The embedded form is a cross-origin iframe, so the app's CSS cannot style it. Catalyst lets us hand it
// a stylesheet instead (css_url): one per mode, in /public, matching the app's light / dark colours.
const embedCss = (mode) => `/app/auth-embed-${mode === 'dark' ? 'dark' : 'light'}.css`;
// "Forgot password?" swaps the iframe to a separate Catalyst page that ignores css_url and falls back to its
// plain white default unless it gets its own stylesheet (forgot_password_css_url).
const resetCss = (mode) => `/app/auth-reset-${mode === 'dark' ? 'dark' : 'light'}.css`;

// Local UI preview only (REACT_APP_PREVIEW=1): there is no Catalyst here, so a saved copy of the real sign-in
// page is shown instead. Written inline so the production build drops the whole branch (and its chunk).
const PreviewSignin = process.env.NODE_ENV !== 'production' && process.env.REACT_APP_PREVIEW === '1' ? lazy(() => import('../components/PreviewSignin')) : null;

// Embedded authentication: renders Catalyst's sign-in widget inside our own page.
const Login = () => {
  const { theme } = useTheme();
  const [sdkFailed, setSdkFailed] = useState(false);
  // True while the iframe shows Catalyst's password-reset page (it has no way back to sign-in of its own).
  const [resetMode, setResetMode] = useState(false);
  const [formKey, setFormKey] = useState(0);   // bump to rebuild the sign-in form ("Back to sign in")
  // Shown once after the 1-hour inactivity sign-out (components/IdleLogout).
  const [idleNotice] = useState(() => {
    try {
      const v = sessionStorage.getItem(IDLE_NOTICE_KEY);
      sessionStorage.removeItem(IDLE_NOTICE_KEY);
      return v === '1';
    } catch { return false; }
  });

  // (Re)build the form whenever the theme changes so it picks up the matching stylesheet.
  useEffect(() => {
    if (PreviewSignin) return undefined;
    setSdkFailed(false);
    setResetMode(false);
    const box = document.getElementById(CONTAINER_ID);
    if (box) box.innerHTML = '';

    // "Forgot password?" makes the SDK replace the iframe with one pointing at /accounts/p/<id>/password.
    // Its steps differ in height (e-mail, code, new password), so that iframe is sized to its content; it is
    // served from our own domain, so its document can be measured (any failure keeps the CSS min-height).
    let sizer = null;
    const fitReset = (frame) => {
      if (sizer) { sizer.disconnect(); sizer = null; }
      try {
        const doc = frame.contentDocument;
        if (!doc?.body || typeof ResizeObserver === 'undefined') return;
        const fit = () => {
          let bottom = 0;
          for (const el of doc.body.children) {
            if (getComputedStyle(el).position === 'fixed') continue;   // toasts slide in from above
            bottom = Math.max(bottom, el.getBoundingClientRect().bottom);
          }
          if (bottom <= 0) return;
          // + the button's bottom margin (it collapses out of its box) and room for its glow
          frame.style.height = `${Math.ceil(bottom) + 40}px`;
          doc.documentElement.style.overflow = 'hidden';   // only once the frame fits its content
        };
        sizer = new ResizeObserver(fit);
        sizer.observe(doc.body);
        for (const el of doc.body.children) sizer.observe(el);
        fit();
      } catch { /* cross-origin: leave the default height */ }
    };
    const watch = box && new MutationObserver(() => {
      const frame = box.querySelector('iframe[src*="/password"]');
      setResetMode(!!frame);
      if (frame && !frame.dataset.ksFit) {
        frame.dataset.ksFit = '1';
        frame.addEventListener('load', () => fitReset(frame));
      }
    });
    if (watch) watch.observe(box, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });

    let tries = 0;
    // The Catalyst SDK is loaded by <script> tags; wait until it is ready.
    const timer = setInterval(() => {
      const sdk = window.catalyst;
      if (sdk?.auth?.signIn) {
        clearInterval(timer);
        sdk.auth.signIn(CONTAINER_ID, { login_redirect: LOGIN_REDIRECT, css_url: embedCss(theme), forgot_password_css_url: resetCss(theme) });
      } else if (++tries > 100) {          // ~10s
        clearInterval(timer);
        setSdkFailed(true);
      }
    }, 100);
    return () => { clearInterval(timer); if (watch) watch.disconnect(); if (sizer) sizer.disconnect(); };
  }, [theme, formKey]);

  return (
    <div className="login-page">
      <section className="login-hero">
        <div className="login-hero-brand">
          <KeyShareLogo size={34} />
          <span>CRED 360</span>
        </div>
        <h2>Store, share &amp; <em>control</em> every credential.</h2>
        <p>One secure workspace for your team's passwords, with granular permissions, expiring links and a full audit trail.</p>
        <div className="login-features">
          <div className="login-feature"><FiLock size={20} /><b>AES-256 vault</b><small>Secrets encrypted server-side.</small></div>
          <div className="login-feature"><FiUsers size={20} /><b>Team sharing</b><small>Share with users, teams or folders.</small></div>
          <div className="login-feature"><FiLink size={20} /><b>Secure links</b><small>Passphrase-protected, expiring.</small></div>
          <div className="login-feature"><FiActivity size={20} /><b>Audit logs</b><small>Know who accessed what, when.</small></div>
        </div>
      </section>
      <div className="login-card">
        <KeyShareLogo size={60} className="login-logo" />
        <h1 className="login-title">{resetMode ? 'Reset your password' : 'Welcome back'}</h1>
        <p className="login-sub">
          {resetMode ? "We'll help you set a new one" : 'Sign in to your secure password workspace'}
        </p>
        {idleNotice && (
          <p className="login-idle-notice" role="status">
            You were signed out after {IDLE_MINUTES} minutes of inactivity. Sign in again to continue.
          </p>
        )}

        <div className="login-badges">
          <span className="login-badge"><FiLock size={11} /> AES-256 encrypted</span>
          <span className="login-badge"><FiShield size={11} /> Zero-trust sharing</span>
        </div>

        {PreviewSignin ? (
          <div className="login-widget">
            <Suspense fallback={null}><PreviewSignin theme={theme} /></Suspense>
          </div>
        ) : (
          <div id={CONTAINER_ID} className={`login-widget${resetMode ? ' is-reset' : ''}`} />
        )}

        {resetMode && (
          <button type="button" className="login-back" onClick={() => setFormKey(k => k + 1)}>
            <FiArrowLeft size={14} /> Back to sign in
          </button>
        )}

        {sdkFailed && (
          <p className="login-error">
            Couldn't load the sign-in form. Please refresh the page.
          </p>
        )}
      </div>
      <p className="login-footer">CRED 360 · Secure Password Management</p>
    </div>
  );
};

export default Login;
