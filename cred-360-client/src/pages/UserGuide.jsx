import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  RiBookOpenLine, RiLoginBoxLine, RiDashboardLine, RiTeamLine, RiUserAddLine, RiShieldUserLine,
  RiKeyLine, RiEditLine, RiShareLine, RiGlobalLine, RiShareForwardLine, RiChat3Line,
  RiNotification3Line, RiShieldCheckLine, RiBugLine, RiQuestionLine, RiLogoutBoxLine,
  RiSearchLine, RiCloseLine, RiLightbulbLine, RiErrorWarningLine, RiInformationLine,
  RiListCheck2, RiArrowDownSLine, RiArrowRightLine, RiMailLine, RiSmartphoneLine, RiUserLine,
  RiEyeLine, RiEyeOffLine, RiTimerLine, RiFolderLine, RiCheckLine,
  RiShieldKeyholeLine, RiLink, RiCompass3Line, RiArrowLeftLine, RiArrowLeftSLine, RiArrowRightSLine,
  RiRocket2Line, RiLock2Line, RiLifebuoyLine, RiTimeLine, RiHome5Line,
} from 'react-icons/ri';
import { GUIDE_SECTIONS, ROLE_MATRIX } from '../content/userGuide';
import '../styles/user-guide.css';
import { startTour } from '../components/AppTour';

const SECTION_ICONS = {
  'introduction':            RiBookOpenLine,
  'signing-in':              RiLoginBoxLine,
  'dashboard':               RiDashboardLine,
  'teams':                   RiTeamLine,
  'team-members':            RiUserAddLine,
  'roles':                   RiShieldUserLine,
  'adding-credentials':      RiKeyLine,
  'managing-credentials':    RiEditLine,
  'sharing-internal':        RiShareLine,
  'sharing-external':        RiGlobalLine,
  'share-manager':           RiShareForwardLine,
  'team-chat':               RiChat3Line,
  'notifications':           RiNotification3Line,
  'security-best-practices': RiShieldCheckLine,
  'reporting-bugs':          RiBugLine,
  'troubleshooting':         RiQuestionLine,
  'signing-out':             RiLogoutBoxLine,
};

const FLOW_ICONS = {
  eye: RiEyeLine, eyeOff: RiEyeOffLine, timer: RiTimerLine,
  user: RiUserLine, team: RiTeamLine, folder: RiFolderLine,
};

const CALLOUTS = {
  tip:      { Icon: RiLightbulbLine,      label: 'Tip' },
  security: { Icon: RiShieldKeyholeLine,  label: 'Security' },
  note:     { Icon: RiInformationLine,    label: 'Note' },
  warning:  { Icon: RiErrorWarningLine,   label: 'Important' },
};

// ── Search helpers ───────────────────────────────────────────────────────────
const strip = (s) => String(s || '').replace(/\*\*/g, '');

function blockText(b) {
  switch (b.type) {
    case 'steps':
    case 'list':    return [b.title, ...(b.items || [])].join(' ');
    case 'table':   return [b.caption, ...(b.head || []), ...(b.rows || []).flat()].join(' ');
    case 'faq':     return (b.items || []).map(i => `${i.q} ${i.a}`).join(' ');
    case 'flow':    return [b.label, ...(b.nodes || []).map(n => `${n.title} ${n.text}`)].join(' ');
    case 'callout': return [b.title, b.text].join(' ');
    case 'diagram': return 'secure link e-mail passphrase phone sms chat recipient';
    case 'roleMatrix':
      return [...ROLE_MATRIX.roles, ...Object.values(ROLE_MATRIX.descriptions),
        ...ROLE_MATRIX.permissions.map(p => p.label)].join(' ');
    default:        return b.text || '';
  }
}

const SEARCH_INDEX = GUIDE_SECTIONS.map(s => ({
  id: s.id,
  text: strip([s.title, s.summary, ...s.blocks.map(blockText)].join(' ')).toLowerCase(),
}));

// ── Inline text: **bold** marks on-screen labels ─────────────────────────────
function Rich({ text }) {
  const parts = String(text || '').split(/(\*\*[^*]+\*\*)/g);
  return (
    <>
      {parts.map((p, i) => (
        p.length > 4 && p.startsWith('**') && p.endsWith('**')
          ? <strong key={i} className="ug-ui">{p.slice(2, -2)}</strong>
          : <React.Fragment key={i}>{p}</React.Fragment>
      ))}
    </>
  );
}

// ── Illustrations ────────────────────────────────────────────────────────────
function Flow({ label, nodes }) {
  return (
    <figure className="ug-figure">
      <ol className="ug-flow" aria-label={label}>
        {nodes.map((n, i) => {
          const Icon = FLOW_ICONS[n.icon] || RiCheckLine;
          return (
            <li key={i} className="ug-flow-item">
              <div className="ug-flow-node">
                <span className="ug-flow-icon" aria-hidden="true"><Icon size={20} /></span>
                <span className="ug-flow-title">{n.title}</span>
                <span className="ug-flow-text">{n.text}</span>
              </div>
              {i < nodes.length - 1 && (
                <span className="ug-flow-arrow" aria-hidden="true"><RiArrowRightLine size={18} /></span>
              )}
            </li>
          );
        })}
      </ol>
      {label && <figcaption className="ug-figcaption">{label}</figcaption>}
    </figure>
  );
}

function ExternalShareDiagram() {
  return (
    <figure className="ug-figure">
      <div className="ug-ext" role="img"
        aria-label="You share the item. CRED 360 e-mails the recipient a secure link. You send the passphrase separately by phone, SMS or chat. The recipient needs both to open the item.">
        <div className="ug-ext-node ug-ext-you">
          <span className="ug-flow-icon"><RiUserLine size={20} /></span>
          <span className="ug-flow-title">You share</span>
          <span className="ug-flow-text">CRED 360 creates a link and a one-time passphrase</span>
        </div>

        <div className="ug-ext-lanes">
          <div className="ug-ext-lane ug-ext-lane-mail">
            <span className="ug-ext-lane-icon"><RiMailLine size={18} /></span>
            <div>
              <span className="ug-ext-lane-title">Channel 1: e-mail</span>
              <span className="ug-ext-lane-text"><RiLink size={13} /> Secure link only</span>
            </div>
          </div>
          <div className="ug-ext-lane ug-ext-lane-phone">
            <span className="ug-ext-lane-icon"><RiSmartphoneLine size={18} /></span>
            <div>
              <span className="ug-ext-lane-title">Channel 2: you send it</span>
              <span className="ug-ext-lane-text"><RiShieldKeyholeLine size={13} /> Passphrase by phone, SMS or chat</span>
            </div>
          </div>
        </div>

        <div className="ug-ext-node ug-ext-them">
          <span className="ug-flow-icon"><RiCheckLine size={20} /></span>
          <span className="ug-flow-title">Recipient opens it</span>
          <span className="ug-flow-text">Link + passphrase, before the link expires</span>
        </div>
      </div>
      <figcaption className="ug-figcaption">
        Two separate channels: a forwarded or intercepted e-mail alone opens nothing.
      </figcaption>
    </figure>
  );
}

const DIAGRAMS = { externalShare: ExternalShareDiagram };

function RoleMatrix() {
  const { roles, permissions, grants, descriptions } = ROLE_MATRIX;
  const has = (role, key) => grants[role] === 'ALL' || (grants[role] || []).includes(key);
  let lastGroup = null;
  return (
    <>
      <div className="ug-role-cards">
        {roles.map(r => (
          <div key={r} className="ug-role-card">
            <span className="ug-role-name">{r}</span>
            <span className="ug-role-desc">{descriptions[r]}</span>
          </div>
        ))}
      </div>
      <div className="ug-table-wrap" tabIndex={0} role="region" aria-label="Role permissions table">
        <table className="ug-table ug-matrix">
          <caption className="ug-table-caption">What each role can do</caption>
          <thead>
            <tr>
              <th scope="col">Permission</th>
              {roles.map(r => <th key={r} scope="col" className="ug-center">{r}</th>)}
            </tr>
          </thead>
          <tbody>
            {permissions.map(p => {
              const groupRow = p.group !== lastGroup;
              lastGroup = p.group;
              return (
                <React.Fragment key={p.key}>
                  {groupRow && (
                    <tr className="ug-matrix-group"><th scope="rowgroup" colSpan={roles.length + 1}>{p.group}</th></tr>
                  )}
                  <tr>
                    <th scope="row">{p.label}</th>
                    {roles.map(r => (
                      <td key={r} className="ug-center">
                        {has(r, p.key)
                          ? <span className="ug-yes"><RiCheckLine size={16} aria-hidden="true" /><span className="ug-sr">Yes</span></span>
                          : <span className="ug-no" aria-hidden="true">–</span>}
                        {!has(r, p.key) && <span className="ug-sr">No</span>}
                      </td>
                    ))}
                  </tr>
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ── Blocks ───────────────────────────────────────────────────────────────────
function Block({ block }) {
  switch (block.type) {
    case 'h3':
      return <h3 className="ug-h3"><Rich text={block.text} /></h3>;
    case 'steps':
      return (
        <div className="ug-steps-wrap">
          {block.title && <p className="ug-block-title"><RiListCheck2 size={15} aria-hidden="true" /> {block.title}</p>}
          <ol className="ug-steps">
            {block.items.map((t, i) => <li key={i}><Rich text={t} /></li>)}
          </ol>
        </div>
      );
    case 'list':
      return (
        <div>
          {block.title && <p className="ug-block-title">{block.title}</p>}
          <ul className="ug-list">
            {block.items.map((t, i) => <li key={i}><Rich text={t} /></li>)}
          </ul>
        </div>
      );
    case 'callout': {
      const c = CALLOUTS[block.variant] || CALLOUTS.note;
      return (
        <aside className={`ug-callout ug-callout-${block.variant || 'note'}`}>
          <c.Icon size={18} className="ug-callout-icon" aria-hidden="true" />
          <div>
            <p className="ug-callout-title">{block.title || c.label}</p>
            <p className="ug-callout-text"><Rich text={block.text} /></p>
          </div>
        </aside>
      );
    }
    case 'table':
      return (
        <div className="ug-table-wrap" tabIndex={0} role="region" aria-label={block.caption || 'Table'}>
          <table className="ug-table">
            {block.caption && <caption className="ug-table-caption">{block.caption}</caption>}
            <thead>
              <tr>{block.head.map((h, i) => <th key={i} scope="col">{h}</th>)}</tr>
            </thead>
            <tbody>
              {block.rows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (ci === 0
                    ? <th key={ci} scope="row"><Rich text={cell} /></th>
                    : <td key={ci}><Rich text={cell} /></td>))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'faq':
      return (
        <div className="ug-faq">
          {block.items.map((item, i) => (
            <details key={i} className="ug-faq-item">
              <summary className="ug-faq-q">
                <span><Rich text={item.q} /></span>
                <RiArrowDownSLine size={18} className="ug-faq-chevron" aria-hidden="true" />
              </summary>
              <p className="ug-faq-a"><Rich text={item.a} /></p>
            </details>
          ))}
        </div>
      );
    case 'flow':
      return <Flow label={block.label} nodes={block.nodes || []} />;
    case 'diagram': {
      const D = DIAGRAMS[block.name];
      return D ? <D /> : null;
    }
    case 'roleMatrix':
      return <RoleMatrix />;
    default:
      return <p className="ug-p"><Rich text={block.text} /></p>;
  }
}

// ── Topic groups (home page categories and the reader's side list) ──────────
const GROUPS = [
  { key: 'start',   title: 'Getting started',     Icon: RiRocket2Line,  blurb: 'Sign in and find your way around.',         ids: ['introduction', 'signing-in', 'dashboard'] },
  { key: 'vault',   title: 'Passwords & folders', Icon: RiKeyLine,      blurb: 'Save, organise and update credentials.',     ids: ['adding-credentials', 'managing-credentials'] },
  { key: 'sharing', title: 'Sharing',             Icon: RiShareLine,    blurb: 'Share inside the team or with outsiders.',    ids: ['sharing-internal', 'sharing-external', 'share-manager'] },
  { key: 'teams',   title: 'Teams & people',      Icon: RiTeamLine,     blurb: 'Teams, members, roles and chat.',             ids: ['teams', 'team-members', 'roles', 'team-chat'] },
  { key: 'account', title: 'Account & security',  Icon: RiLock2Line,    blurb: 'Alerts, safe habits and signing out.',        ids: ['notifications', 'security-best-practices', 'signing-out'] },
  { key: 'help',    title: 'Help & support',      Icon: RiLifebuoyLine, blurb: 'Fix common problems or tell us about one.',   ids: ['troubleshooting', 'reporting-bugs'] },
];

const BY_ID = Object.fromEntries(GUIDE_SECTIONS.map((s) => [s.id, s]));
// Reading order follows the groups; a section missing from every group is appended at the end
// (and shown under "More") so new content never disappears.
const UNGROUPED = GUIDE_SECTIONS.map((s) => s.id).filter((id) => !GROUPS.some((g) => g.ids.includes(id)));
const ALL_GROUPS = UNGROUPED.length
  ? [...GROUPS, { key: 'more', title: 'More', Icon: RiBookOpenLine, blurb: 'Other guides.', ids: UNGROUPED }]
  : GROUPS;
const ORDER = ALL_GROUPS.flatMap((g) => g.ids).filter((id) => BY_ID[id]);
const groupOf = (id) => ALL_GROUPS.find((g) => g.ids.includes(id));
const indexText = (id) => SEARCH_INDEX.find((x) => x.id === id)?.text || '';
const readMinutes = (id) => Math.max(1, Math.round(indexText(id).split(/\s+/).length / 200));
const POPULAR = ['sharing-external', 'roles', 'adding-credentials', 'troubleshooting'];

const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const matchWords = (q) => q.trim().toLowerCase().split(/\s+/).filter(Boolean);

function TopicCard({ id, onOpen }) {
  const s = BY_ID[id];
  if (!s) return null;
  const Icon = SECTION_ICONS[id] || RiBookOpenLine;
  return (
    <a href={`#/guide?section=${id}`} className="ug-card" onClick={(e) => { e.preventDefault(); onOpen(id); }}>
      <span className="ug-card-icon" aria-hidden="true"><Icon size={20} /></span>
      <span className="ug-card-body">
        <span className="ug-card-title">{s.title}</span>
        {s.summary && <span className="ug-card-sum">{s.summary}</span>}
      </span>
      <RiArrowRightLine size={18} className="ug-card-go" aria-hidden="true" />
    </a>
  );
}

function SearchBox({ id, value, onChange, placeholder, big }) {
  return (
    <div className={`ug-search ${big ? 'ug-search-big' : ''}`} role="search">
      <RiSearchLine size={big ? 20 : 16} className="ug-search-icon" aria-hidden="true" />
      <label htmlFor={id} className="ug-sr">Search the guide</label>
      <input
        id={id}
        type="search"
        className="ug-search-input"
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') onChange(''); }}
        autoComplete="off"
      />
      {value && (
        <button type="button" className="ug-search-clear" onClick={() => onChange('')} aria-label="Clear search">
          <RiCloseLine size={16} />
        </button>
      )}
    </div>
  );
}

// ── Home: banner + search, quick actions, topics by category ────────────────
function GuideHome({ query, setQuery, matches, onOpen, onTour }) {
  return (
    <>
      <header className="ug-banner">
        <span className="ug-banner-eyebrow"><RiBookOpenLine size={14} aria-hidden="true" /> CRED 360 Help Center</span>
        <h1 className="ug-banner-title">How can we help?</h1>
        <p className="ug-banner-sub">Guides for storing, organising and sharing credentials safely.</p>
        <SearchBox id="ug-search" big value={query} onChange={setQuery} placeholder="Search, e.g. passphrase, expiry, team chat" />
        <div className="ug-popular">
          <span className="ug-popular-label">Popular:</span>
          {POPULAR.filter((id) => BY_ID[id]).map((id) => (
            <button key={id} type="button" className="ug-chip" onClick={() => onOpen(id)}>{BY_ID[id].title}</button>
          ))}
        </div>
      </header>

      {matches ? (
        <section className="ug-results" aria-live="polite">
          <h2 className="ug-results-title">
            {matches.length} result{matches.length === 1 ? '' : 's'} for "{query.trim()}"
          </h2>
          {matches.length ? (
            <div className="ug-card-grid">{matches.map((id) => <TopicCard key={id} id={id} onOpen={onOpen} />)}</div>
          ) : (
            <div className="ug-empty">
              <RiSearchLine size={28} aria-hidden="true" />
              <p className="ug-empty-title">Nothing matches "{query.trim()}"</p>
              <p className="ug-empty-text">Try a different word, such as "share", "folder" or "expiry".</p>
              <button type="button" className="ug-btn" onClick={() => setQuery('')}>Clear search</button>
            </div>
          )}
        </section>
      ) : (
        <>
          <div className="ug-quick">
            <button type="button" className="ug-quick-card" onClick={onTour}>
              <span className="ug-quick-icon" aria-hidden="true"><RiCompass3Line size={22} /></span>
              <span className="ug-quick-text"><span className="ug-quick-title">Take the tour</span><span className="ug-quick-sub">A one-minute walk around the app</span></span>
            </button>
            <button type="button" className="ug-quick-card" onClick={() => onOpen('sharing-external')}>
              <span className="ug-quick-icon" aria-hidden="true"><RiGlobalLine size={22} /></span>
              <span className="ug-quick-text"><span className="ug-quick-title">Share with someone outside</span><span className="ug-quick-sub">Secure link plus a passphrase</span></span>
            </button>
            <button type="button" className="ug-quick-card" onClick={() => onOpen('troubleshooting')}>
              <span className="ug-quick-icon" aria-hidden="true"><RiLifebuoyLine size={22} /></span>
              <span className="ug-quick-text"><span className="ug-quick-title">Something not working?</span><span className="ug-quick-sub">Common issues and fixes</span></span>
            </button>
          </div>

          {ALL_GROUPS.map((g) => {
            const ids = g.ids.filter((id) => BY_ID[id]);
            if (!ids.length) return null;
            return (
              <section key={g.key} className="ug-group" aria-labelledby={`ug-g-${g.key}`}>
                <div className="ug-group-head">
                  <span className="ug-group-icon" aria-hidden="true"><g.Icon size={18} /></span>
                  <div className="ug-group-titles">
                    <h2 id={`ug-g-${g.key}`} className="ug-group-title">{g.title}</h2>
                    <p className="ug-group-blurb">{g.blurb}</p>
                  </div>
                  <span className="ug-group-count">{ids.length} {ids.length === 1 ? 'guide' : 'guides'}</span>
                </div>
                <div className="ug-card-grid">{ids.map((id) => <TopicCard key={id} id={id} onOpen={onOpen} />)}</div>
              </section>
            );
          })}
        </>
      )}
    </>
  );
}

// ── Reader: one topic at a time, with the topic list beside it ──────────────
function GuideArticle({ id, onOpen, onHome }) {
  const s = BY_ID[id];
  const g = groupOf(id);
  const Icon = SECTION_ICONS[id] || RiBookOpenLine;
  const pos = ORDER.indexOf(id);
  const prev = pos > 0 ? ORDER[pos - 1] : null;
  const next = pos >= 0 && pos < ORDER.length - 1 ? ORDER[pos + 1] : null;
  const [filter, setFilter] = useState('');
  const words = matchWords(filter);
  const hit = (tid) => !words.length || words.every((w) => indexText(tid).includes(w));

  return (
    <div className="ug-reader">
      <nav className="ug-side" aria-label="Guide topics">
        <button type="button" className="ug-back" onClick={onHome}>
          <RiArrowLeftLine size={16} aria-hidden="true" /> All topics
        </button>
        <SearchBox id="ug-search-side" value={filter} onChange={setFilter} placeholder="Filter topics" />
        <div className="ug-side-scroll">
          {ALL_GROUPS.map((grp) => {
            const ids = grp.ids.filter((tid) => BY_ID[tid] && hit(tid));
            if (!ids.length) return null;
            return (
              <div key={grp.key} className="ug-side-group">
                <p className="ug-side-heading">{grp.title}</p>
                <ul>
                  {ids.map((tid) => (
                    <li key={tid}>
                      <a
                        href={`#/guide?section=${tid}`}
                        className={`ug-side-link ${tid === id ? 'is-active' : ''}`}
                        aria-current={tid === id ? 'page' : undefined}
                        onClick={(e) => { e.preventDefault(); onOpen(tid); }}
                      >
                        {BY_ID[tid].title}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
          {!ORDER.some(hit) && <p className="ug-side-empty">No matching topics</p>}
        </div>
      </nav>

      <article className="ug-article" aria-labelledby="ug-article-title">
        <nav className="ug-crumbs" aria-label="Breadcrumb">
          <button type="button" onClick={onHome}><RiHome5Line size={14} aria-hidden="true" /> Help Center</button>
          <RiArrowRightSLine size={14} aria-hidden="true" />
          {g && <><span>{g.title}</span><RiArrowRightSLine size={14} aria-hidden="true" /></>}
          <span className="ug-crumb-current" aria-current="page">{s.title}</span>
        </nav>

        <header className="ug-article-head">
          <span className="ug-article-icon" aria-hidden="true"><Icon size={26} /></span>
          <div className="ug-article-titles">
            <h1 id="ug-article-title" className="ug-article-title" tabIndex={-1}>{s.title}</h1>
            {s.summary && <p className="ug-article-sum">{s.summary}</p>}
            <span className="ug-article-meta"><RiTimeLine size={13} aria-hidden="true" /> {readMinutes(id)} min read</span>
          </div>
        </header>

        <div className="ug-section-body">
          {s.blocks.map((b, i) => <Block key={i} block={b} />)}
        </div>

        <footer className="ug-pager">
          {prev ? (
            <button type="button" className="ug-pager-btn" onClick={() => onOpen(prev)}>
              <span className="ug-pager-dir"><RiArrowLeftSLine size={16} aria-hidden="true" /> Previous</span>
              <span className="ug-pager-title">{BY_ID[prev].title}</span>
            </button>
          ) : <span />}
          {next ? (
            <button type="button" className="ug-pager-btn is-next" onClick={() => onOpen(next)}>
              <span className="ug-pager-dir">Next <RiArrowRightSLine size={16} aria-hidden="true" /></span>
              <span className="ug-pager-title">{BY_ID[next].title}</span>
            </button>
          ) : <span />}
        </footer>
      </article>
    </div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────
export default function UserGuide() {
  const location = useLocation();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');

  // #/guide shows the Help Center home; #/guide?section=<id> opens that topic.
  const paramId = new URLSearchParams(location.search).get('section');
  const activeId = paramId && BY_ID[paramId] ? paramId : null;

  const matches = useMemo(() => {
    const words = matchWords(query);
    if (!words.length) return null;
    return ORDER.filter((id) => words.every((w) => indexText(id).includes(w)));
  }, [query]);

  const open = useCallback((id) => navigate({ search: `?section=${id}` }), [navigate]);
  const home = useCallback(() => navigate({ search: '' }), [navigate]);
  const tour = useCallback(() => { navigate('/'); setTimeout(startTour, 300); }, [navigate]);

  // New topic (or back home): start at the top, and move focus to the title for screen readers.
  const first = useRef(true);
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: first.current || reduceMotion() ? 'auto' : 'smooth' });
    first.current = false;
    if (activeId) document.getElementById('ug-article-title')?.focus({ preventScroll: true });
  }, [activeId]);

  return (
    <div className="ug-page">
      {activeId
        ? <GuideArticle key={activeId} id={activeId} onOpen={open} onHome={home} />
        : <GuideHome query={query} setQuery={setQuery} matches={matches} onOpen={open} onTour={tour} />}
    </div>
  );
}
