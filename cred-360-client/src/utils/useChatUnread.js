import { useEffect, useRef, useState } from 'react';
import api from '../services/api';
import { subscribe, isLive, onLiveChange } from '../services/realtime';

const API = '/server/cred_360_function';
const FALLBACK_MS = 3 * 60 * 1000;

// Total unread Quick Chat messages for the sidebar badge.
// Cost-aware: one request on start; after that only when a live ping concerns one of MY
// conversations (debounced), when the tab becomes visible again, or a slow fallback while visible.
// The Quick Chat page publishes its fresher numbers through the 'qc-unread' window event, so
// opening a conversation clears the badge without another request.
export default function useChatUnread(myId) {
  const [total, setTotal] = useState(0);
  const ids = useRef(new Set());
  const busy = useRef(false);

  useEffect(() => {
    if (!myId) return undefined;
    let timer = null, alive = true;
    const load = async () => {
      if (busy.current || document.visibilityState !== 'visible') return;
      busy.current = true;
      try {
        const res = await api.get(`${API}/api/chat/conversations`, { ttl: 15000 });
        if (!alive) return;
        ids.current = new Set((res.data?.conversations || []).map(c => String(c.id)));
        setTotal(res.data?.unread_total || 0);
      } catch (e) { /* badge is best effort */ } finally { busy.current = false; }
    };
    const soon = () => { clearTimeout(timer); timer = setTimeout(load, 2500); };

    load();
    const off = subscribe((p) => {
      if (!p || p.t !== 'msg' || String(p.uid || '') === String(myId)) return;
      const id = String(p.team_id || '');
      if (ids.current.has(id) || (/^dm-/.test(id) && id.split('-').slice(1).includes(String(myId)))) soon();
    });
    const onVis = () => { if (document.visibilityState === 'visible') soon(); };
    const onPage = (e) => { if (typeof e.detail === 'number') setTotal(e.detail); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('qc-unread', onPage);
    // The live socket already triggers reloads; the slow poll only runs while it is down, and one
    // catch-up load happens when it comes back.
    const poll = setInterval(() => { if (!isLive()) load(); }, FALLBACK_MS);
    const offLive = onLiveChange((on) => { if (on) soon(); });
    return () => {
      alive = false; off(); offLive(); clearTimeout(timer); clearInterval(poll);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('qc-unread', onPage);
    };
  }, [myId]);

  return total;
}
