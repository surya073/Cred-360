import React, { useEffect, useState } from 'react';
import { RiSpyLine, RiShieldCheckLine } from 'react-icons/ri';
import { pwnedCount, formatCount } from '../utils/breach';

// Under the password field: warns when the typed password appears in known data breaches.
// Waits until typing pauses; only a 5-character hash prefix leaves the browser.
const BreachHint = ({ password }) => {
  const [state, setState] = useState({ status: 'idle', count: 0 });

  useEffect(() => {
    if (!password || password.length < 4) { setState({ status: 'idle', count: 0 }); return undefined; }
    const ctl = new AbortController();
    setState((s) => ({ ...s, status: 'checking' }));
    const t = setTimeout(async () => {
      try {
        const count = await pwnedCount(password, { signal: ctl.signal });
        setState({ status: count ? 'leaked' : 'clean', count });
      } catch (e) {
        if (e.name !== 'AbortError') setState({ status: 'error', count: 0 });
      }
    }, 600);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [password]);

  if (state.status === 'leaked') {
    return (
      <p className="breach-hint leaked" role="alert">
        <RiSpyLine size={14} aria-hidden="true" />
        Found in {formatCount(state.count)} data breach{state.count === 1 ? '' : 'es'}. Choose a different password.
      </p>
    );
  }
  if (state.status === 'clean') {
    return (
      <p className="breach-hint clean">
        <RiShieldCheckLine size={14} aria-hidden="true" /> Not found in known data breaches
      </p>
    );
  }
  if (state.status === 'checking') return <p className="breach-hint muted">Checking known data breaches…</p>;
  return null; // idle, or the service is unreachable (stay quiet; the vault check reports errors)
};

export default BreachHint;
