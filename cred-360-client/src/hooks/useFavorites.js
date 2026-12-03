import { useCallback, useEffect, useRef, useState } from 'react';
import axios from '../services/api';
import { readBreachResults, BREACH_EVENT } from '../utils/breach';

const API = '/server/cred_360_function';
const FAV_EVENT = 'cred360:favorites-updated';

// Starred passwords for the signed-in user, synced to their account (PasswordFavorites table).
// `ids` is a Set of password ids; `items` are the starred passwords (no secrets) for the Dashboard.
export function useFavorites() {
  const [ids, setIds] = useState(() => new Set());
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const selfRef = useRef(Symbol('favorites')); // tells this hook's own change events apart from others

  const load = useCallback(async (fresh) => {
    try {
      const res = await axios.get(`${API}/api/passwords/favorites`, { fresh: fresh === true, ttl: 120000 });
      setIds(new Set((res.data?.ids || []).map(String)));
      setItems(res.data?.data || []);
    } catch { /* keep what we have */ } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    // Another component changed a star: reload. Our own change is already applied locally.
    const onUpdate = (e) => { if (e.detail !== selfRef.current) load(true); };
    window.addEventListener(FAV_EVENT, onUpdate);
    return () => window.removeEventListener(FAV_EVENT, onUpdate);
  }, [load]);

  // Optimistic: the star flips at once and rolls back if the server refuses.
  const toggle = useCallback(async (passwordId) => {
    const id = String(passwordId);
    const next = !ids.has(id);
    setIds((prev) => { const s = new Set(prev); if (next) s.add(id); else s.delete(id); return s; });
    try {
      await axios.put(`${API}/api/passwords/${id}/favorite`, { favorite: next });
      if (!next) setItems((prev) => prev.filter((p) => String(p.ROWID) !== id)); // added items appear on the next load
      window.dispatchEvent(new CustomEvent(FAV_EVENT, { detail: selfRef.current }));
      return next;
    } catch (e) {
      setIds((prev) => { const s = new Set(prev); if (next) s.delete(id); else s.add(id); return s; });
      throw e;
    }
  }, [ids]);

  return { ids, items, loading, toggle, isFav: (id) => ids.has(String(id)) };
}

// Latest vault breach results for this session, kept in sync across the app.
export function useBreachResults(userId) {
  const [result, setResult] = useState(() => readBreachResults(userId));
  useEffect(() => {
    setResult(readBreachResults(userId));
    const on = (e) => setResult(e.detail);
    window.addEventListener(BREACH_EVENT, on);
    return () => window.removeEventListener(BREACH_EVENT, on);
  }, [userId]);
  return result;
}
