import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  RiChat3Line, RiSearchLine, RiTeamLine, RiUser3Line, RiAddLine, RiArrowLeftLine,
  RiErrorWarningLine, RiRefreshLine, RiMessage3Line,
} from 'react-icons/ri';
import api from '../services/api';
import { useAuth } from '../context/AuthContext';
import { subscribe, isLive, onLiveChange } from '../services/realtime';
import TeamChat from '../components/TeamChat';
import CloseButton from '../components/CloseButton';

const API = '/server/cred_360_function';
const API_PEOPLE = '/server/cred_360_people_function';
const FALLBACK_POLL_MS = 60 * 1000; // only while the tab is visible; live pings refresh sooner

// Quick Chat: one place for every conversation you are part of, team chats plus one-to-one.
// The server decides what is visible: a team chat shows messages from when you joined, and
// one-to-one chats are readable only by their two participants.

const initials = (name = '') => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';

function relTime(utc) {
  if (!utc) return '';
  const d = new Date(String(utc).replace(' ', 'T') + 'Z');
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const diffDays = (now - d) / 86_400_000;
  if (diffDays < 7) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

export default function QuickChat() {
  const { user } = useAuth();
  const myId = String(user?.user_id || '');
  const location = useLocation();
  const navigate = useNavigate();

  const [convs, setConvs] = useState([]);
  const [people, setPeople] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState(() => new URLSearchParams(location.search).get('c') || '');
  const [picker, setPicker] = useState(false);
  const [pickQuery, setPickQuery] = useState('');
  const [teamMembers, setTeamMembers] = useState({}); // teamId -> members
  const inflight = useRef(false);

  const load = useCallback(async (quiet = false) => {
    if (inflight.current) return;
    inflight.current = true;
    if (!quiet) setLoading(true);
    try {
      const res = await api.get(`${API}/api/chat/conversations`, { fresh: true });
      setConvs(res.data?.conversations || []);
      window.dispatchEvent(new CustomEvent('qc-unread', { detail: res.data?.unread_total || 0 }));
      setPeople(res.data?.people || []);
      setError('');
    } catch (e) {
      if (!quiet) setError(e.response?.data?.error || 'Could not load your conversations');
    } finally {
      inflight.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Refresh the list when a live ping concerns one of my conversations; otherwise a slow,
  // visibility-aware fallback poll. No polling at all while the tab is hidden.
  const convIds = useMemo(() => new Set(convs.map(c => String(c.id))), [convs]);
  const convIdsRef = useRef(convIds);
  convIdsRef.current = convIds;
  useEffect(() => {
    let timer = null;
    const debounced = () => { clearTimeout(timer); timer = setTimeout(() => load(true), 1500); };
    const off = subscribe((p) => {
      if (!p || (p.t !== 'msg' && p.t !== 'read')) return;
      const id = String(p.team_id || '');
      // New direct conversations are not in the list yet, so a dm ping naming me also counts.
      if (convIdsRef.current.has(id) || (/^dm-/.test(id) && id.split('-').slice(1).includes(myId))) debounced();
    });
    // Live pings already reload the list; polling is only the fallback while the socket is down,
    // plus one catch-up load when it comes back.
    const poll = setInterval(() => { if (document.visibilityState === 'visible' && !isLive()) load(true); }, FALLBACK_POLL_MS);
    const offLive = onLiveChange((on) => { if (on) debounced(); });
    const onVis = () => { if (document.visibilityState === 'visible') load(true); };
    document.addEventListener('visibilitychange', onVis);
    return () => { off(); offLive(); clearInterval(poll); clearTimeout(timer); document.removeEventListener('visibilitychange', onVis); };
  }, [load, myId]);

  // Keep ?c= in the URL so a conversation can be linked to and survives refresh.
  const open = useCallback((id) => {
    setActiveId(id);
    setPicker(false);
    const params = new URLSearchParams(location.search);
    if (id) params.set('c', id); else params.delete('c');
    navigate({ pathname: location.pathname, search: params.toString() ? `?${params}` : '' }, { replace: true });
    // Opening marks it read on the server (TeamChat does that); reflect it right away.
    setConvs(prev => {
      const next = prev.map(c => (String(c.id) === String(id) ? { ...c, unread: 0 } : c));
      window.dispatchEvent(new CustomEvent('qc-unread', { detail: next.reduce((n, c) => n + (c.unread || 0), 0) }));
      return next;
    });
  }, [location.pathname, location.search, navigate]);

  const active = useMemo(() => {
    const c = convs.find(x => String(x.id) === String(activeId));
    if (c) return c;
    const p = people.find(x => x.dm_id === activeId);
    if (p) return { id: p.dm_id, kind: 'dm', name: p.name, peer: { user_id: p.user_id, email: p.email }, last: null, unread: 0 };
    return null;
  }, [convs, people, activeId]);

  // Team members for the active team chat (names for read receipts and mentions). Loaded once per team.
  useEffect(() => {
    if (!active || active.kind !== 'team' || teamMembers[active.id]) return;
    api.get(`${API_PEOPLE}/api/teams/${active.id}/members`)
      .then(res => setTeamMembers(m => ({ ...m, [active.id]: res.data?.data || [] })))
      .catch(() => setTeamMembers(m => ({ ...m, [active.id]: [] })));
  }, [active, teamMembers]);

  const members = useMemo(() => {
    if (!active) return [];
    if (active.kind === 'dm') {
      return [
        { user_id: myId, name: 'You' },
        { user_id: active.peer.user_id, name: active.name, email: active.peer.email },
      ];
    }
    return teamMembers[active.id] || [];
  }, [active, myId, teamMembers]);

  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => (q
    ? convs.filter(c => `${c.name} ${c.last?.text || ''} ${c.peer?.email || ''}`.toLowerCase().includes(q))
    : convs), [convs, q]);
  const teams = filtered.filter(c => c.kind === 'team');
  const dms = filtered.filter(c => c.kind === 'dm');
  const totalUnread = convs.reduce((n, c) => n + (c.unread || 0), 0);

  const pq = pickQuery.trim().toLowerCase();
  const pickList = useMemo(() => people.filter(p => !pq || `${p.name} ${p.email}`.toLowerCase().includes(pq)).slice(0, 50), [people, pq]);

  const Row = ({ c }) => (
    <button type="button" className={`qc-row ${String(c.id) === String(activeId) ? 'is-active' : ''} ${c.unread ? 'is-unread' : ''}`}
      onClick={() => open(String(c.id))} aria-current={String(c.id) === String(activeId) ? 'true' : undefined}>
      <span className={`qc-avatar ${c.kind === 'team' ? 'is-team' : ''}`} aria-hidden="true">
        {c.kind === 'team' ? <RiTeamLine size={16} /> : initials(c.name)}
      </span>
      <span className="qc-row-main">
        <span className="qc-row-top">
          <span className="qc-row-name">{c.name}</span>
          <span className="qc-row-time">{relTime(c.last?.created_time)}</span>
        </span>
        <span className="qc-row-bottom">
          <span className="qc-row-preview">
            {c.last
              ? <>{c.kind === 'team' && c.last.sender_id !== myId ? `${(c.last.sender_name || '').split(' ')[0]}: ` : ''}{c.last.sender_id === myId ? 'You: ' : ''}{c.last.text || '…'}</>
              : <em>No messages yet</em>}
          </span>
          {c.unread > 0 && <span className="qc-badge" aria-label={`${c.unread} unread`}>{c.unread > 99 ? '99+' : c.unread}</span>}
        </span>
      </span>
    </button>
  );

  return (
    <div className={`qc-page ${active ? 'has-active' : ''}`}>
      <aside className="qc-list" aria-label="Conversations">
        <div className="qc-list-head">
          <div className="qc-title">
            <RiChat3Line size={20} />
            <h1>Quick Chat</h1>
            {totalUnread > 0 && <span className="qc-badge">{totalUnread}</span>}
          </div>
          <button type="button" className="btn btn-primary qc-new" onClick={() => { setPicker(true); setPickQuery(''); }}>
            <RiAddLine size={16} /> <span>New</span>
          </button>
        </div>
        <label className="qc-search">
          <RiSearchLine size={15} aria-hidden="true" />
          <input type="search" placeholder="Search conversations" value={query} onChange={e => setQuery(e.target.value)} aria-label="Search conversations" />
        </label>

        <div className="qc-scroll">
          {loading && !convs.length && (
            <div className="qc-skel" aria-busy="true">{[0, 1, 2, 3, 4].map(i => <div key={i} className="qc-skel-row" />)}</div>
          )}
          {!loading && error && (
            <div className="qc-state is-error" role="alert">
              <RiErrorWarningLine size={22} />
              <p>{error}</p>
              <button type="button" className="btn btn-secondary" onClick={() => load()}><RiRefreshLine size={15} /> Retry</button>
            </div>
          )}
          {!loading && !error && !convs.length && (
            <div className="qc-state">
              <RiMessage3Line size={26} />
              <p>No conversations yet.</p>
              <button type="button" className="btn btn-primary" onClick={() => setPicker(true)}>Start a conversation</button>
            </div>
          )}
          {dms.length > 0 && (
            <section>
              <h2 className="qc-section">Direct messages</h2>
              {dms.map(c => <Row key={c.id} c={c} />)}
            </section>
          )}
          {teams.length > 0 && (
            <section>
              <h2 className="qc-section">Teams</h2>
              {teams.map(c => <Row key={c.id} c={c} />)}
            </section>
          )}
          {q && !filtered.length && convs.length > 0 && <p className="qc-empty-search">No conversation matches "{query}".</p>}
        </div>
      </aside>

      <section className="qc-pane" aria-label={active ? `Conversation with ${active.name}` : 'No conversation selected'}>
        {active ? (
          <>
            <button type="button" className="qc-back" onClick={() => open('')} aria-label="Back to conversations">
              <RiArrowLeftLine size={18} /> Conversations
            </button>
            {active.kind === 'team' && active.is_active === false && (
              <div className="qc-note">This team is inactive. You can read past messages.</div>
            )}
            <div className="qc-chat">
              <TeamChat key={active.id} team={{ ROWID: String(active.id), name: active.name }} currentUser={user} members={members} />
            </div>
          </>
        ) : (
          <div className="qc-placeholder">
            <span className="qc-placeholder-icon"><RiChat3Line size={34} /></span>
            <h2>Pick a conversation</h2>
            <p>Team chats show messages from the moment you joined the team. Direct messages are visible only to the two of you.</p>
          </div>
        )}
      </section>

      {picker && (
        <div className="modal-overlay" onClick={() => setPicker(false)}>
          <div className="modal modal-sm qc-picker" role="dialog" aria-modal="true" aria-labelledby="qc-picker-title" onClick={e => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title" id="qc-picker-title">New message</h2>
              <CloseButton onClick={() => setPicker(false)} />
            </div>
            <div className="modal-body">
              <label className="qc-search">
                <RiSearchLine size={15} aria-hidden="true" />
                <input autoFocus type="search" placeholder="Search people by name or e-mail" value={pickQuery} onChange={e => setPickQuery(e.target.value)} aria-label="Search people" />
              </label>
              <div className="qc-people">
                {pickList.map(p => (
                  <button key={p.user_id} type="button" className="qc-row" onClick={() => open(p.dm_id)}>
                    <span className="qc-avatar" aria-hidden="true">{initials(p.name)}</span>
                    <span className="qc-row-main">
                      <span className="qc-row-name">{p.name}</span>
                      <span className="qc-row-preview">{p.email}</span>
                    </span>
                    <RiUser3Line size={15} className="qc-row-go" aria-hidden="true" />
                  </button>
                ))}
                {!pickList.length && <p className="qc-empty-search">Nobody matches "{pickQuery}".</p>}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
