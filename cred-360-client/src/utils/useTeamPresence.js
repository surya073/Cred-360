import { useCallback, useEffect, useRef, useState } from 'react';
import axios from '../services/api';
import { subscribe, onLiveChange, isLive } from '../services/realtime';
import { STREAM_API } from '../components/chat/chatUtils';
import { formatDate, formatTime, dateKey, todayKey } from './dateHelper';

// Who is online in a team, and when each person was last seen.
//
// "Online" comes from the same content-free heartbeat pings the chat uses over the shared realtime
// socket: a member is online for ~3 minutes after their last heartbeat, and the heartbeat is sent
// every 90s while the team page is open and visible. While the Group Chat tab is open the chat sends
// the heartbeat itself (chatActive), so we only listen then. "Last seen" is the last time THIS browser
// saw that person online (or sign off); it is remembered across reloads, so someone this browser has
// never seen shows just "Offline".

const ONLINE_MS = 420000; // online for 7 min after the last heartbeat (beats every 3 min)
const BEAT_MS = 180000;
const PREVIEW = process.env.REACT_APP_PREVIEW === '1';

const storeKey = (teamId) => `ks-seen-${teamId}`;
const readSeen = (teamId) => {
  try { return JSON.parse(localStorage.getItem(storeKey(teamId)) || '{}') || {}; } catch { return {}; }
};
const writeSeen = (teamId, map) => {
  try { localStorage.setItem(storeKey(teamId), JSON.stringify(map)); } catch { /* ignore */ }
};

export const lastSeenLabel = (ms) => {
  const d = new Date(ms);
  const diff = Date.now() - ms;
  if (diff < 60000) return 'Last seen just now';
  const m = Math.floor(diff / 60000);
  if (m < 60) return `Last seen ${m}m ago`;
  const key = dateKey(d);
  if (key === todayKey()) return `Last seen today at ${formatTime(d)}`;
  if (key === dateKey(new Date(Date.now() - 86400000))) return `Last seen yesterday at ${formatTime(d)}`;
  return `Last seen ${formatDate(d)}`;
};

// Preview only (no backend / realtime): stable, believable demo statuses so the UI can be reviewed.
const demoStatus = (uid, index) => {
  if (index % 3 === 0) return { state: 'online', label: 'Online' };
  if (index % 3 === 1) return { state: 'offline', label: lastSeenLabel(Date.now() - (14 + index * 23) * 60000), lastSeen: 1 };
  return { state: 'offline', label: lastSeenLabel(Date.now() - (3 * 3600 + index * 3100) * 1000), lastSeen: 1 };
};

export default function useTeamPresence({ teamId, myId, memberIds = [], chatActive = false }) {
  const id = teamId ? String(teamId) : '';
  const me = myId ? String(myId) : '';

  const [presence, setPresence] = useState({}); // uid -> last heartbeat (ms); 0 = signed off
  const [seen, setSeen] = useState(() => (id ? readSeen(id) : {})); // uid -> last time we saw them online
  const [live, setLive] = useState(isLive());
  const [clock, setClock] = useState(Date.now());

  const chatActiveRef = useRef(chatActive);
  chatActiveRef.current = chatActive;
  const lastSentRef = useRef(0);
  const seenRef = useRef(seen);
  const lastWriteRef = useRef(0);
  const idsRef = useRef(memberIds);
  idsRef.current = memberIds;

  // new team -> start from what we remembered for it
  useEffect(() => {
    setPresence({});
    const s = id ? readSeen(id) : {};
    seenRef.current = s;
    setSeen(s);
  }, [id]);

  const send = useCallback((on = 1) => {
    if (!id || PREVIEW) return;
    lastSentRef.current = Date.now();
    axios.post(`${STREAM_API}/api/ping`, { team_id: id, t: 'pres', on }).catch(() => {});
  }, [id]);

  const remember = useCallback((uid, ts) => {
    const next = { ...seenRef.current, [uid]: ts };
    seenRef.current = next;
    setSeen(next);
    if (ts - lastWriteRef.current > 20000) { lastWriteRef.current = ts; writeSeen(id, next); }
  }, [id]);

  // listen for other members' heartbeats / sign-offs
  useEffect(() => {
    if (!id) return undefined;
    setLive(isLive());
    const offLive = onLiveChange(setLive);
    const offPing = subscribe((p) => {
      if (p?.t !== 'pres' || String(p.team_id) !== id) return;
      const uid = String(p.uid);
      if (uid === me) return;
      const now = Date.now();
      setClock(now);
      setPresence((prev) => {
        const wasOn = prev[uid] && now - prev[uid] < ONLINE_MS;
        // someone just appeared: answer once so they see me online straight away (throttled, no loops)
        if (p.on !== 0 && !wasOn && !chatActiveRef.current && now - lastSentRef.current > 5000) {
          setTimeout(() => send(1), 300 + Math.random() * 700);
        }
        return { ...prev, [uid]: p.on === 0 ? 0 : now };
      });
      remember(uid, now); // online now, or just signed off: either way this is the latest we know
    });
    return () => { offLive(); offPing(); };
  }, [id, me, send, remember]);

  // my own heartbeat while the team page is open (the chat sends it itself while it is open)
  useEffect(() => {
    if (!id || !live) return undefined;
    if (!chatActiveRef.current) send(1);
    const beat = setInterval(() => { if (!document.hidden && !chatActiveRef.current) send(1); }, BEAT_MS);
    const onVis = () => { if (!document.hidden && !chatActiveRef.current) send(1); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(beat);
      document.removeEventListener('visibilitychange', onVis);
      if (!chatActiveRef.current) send(0);
    };
  }, [id, live, send]);

  // keep "Last seen 5m ago" and the online window fresh
  useEffect(() => {
    if (!id) return undefined;
    const tick = setInterval(() => setClock(Date.now()), 30000);
    return () => clearInterval(tick);
  }, [id]);

  const statusOf = (uid) => {
    const u = String(uid);
    if (u === me) return { state: 'online', label: 'Online', self: true };
    if (PREVIEW) return demoStatus(u, Math.max(0, idsRef.current.indexOf(u)));
    const t = presence[u];
    if (t && clock - t < ONLINE_MS) return { state: 'online', label: 'Online' };
    const last = Math.max(t || 0, seen[u] || 0);
    return last ? { state: 'offline', label: lastSeenLabel(last), lastSeen: last } : { state: 'offline', label: 'Offline' };
  };

  return { statusOf, live };
}
