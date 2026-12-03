import { useEffect } from 'react';

// Security nicety: a password someone revealed on screen hides itself again after `ms` (default 30 s),
// so it is not left readable on an unattended screen. Works on any `{ [id]: boolean }` "revealed" map.
// The timer restarts whenever the map changes, so revealing another one gives it a full 30 s too.
export default function useAutoHide(revealed, setRevealed, ms = 30000) {
  useEffect(() => {
    if (!revealed || !Object.values(revealed).some(Boolean)) return undefined;
    const t = setTimeout(() => setRevealed({}), ms);
    return () => clearTimeout(t);
  }, [revealed, setRevealed, ms]);
}
