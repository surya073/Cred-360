import React, { useId, useMemo, useState } from 'react';
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer } from 'recharts';
import { RiPulseLine, RiAddCircleLine, RiShareLine, RiEyeLine, RiTeamLine, RiListUnordered } from 'react-icons/ri';
import '../styles/analytics-wave.css';

// Activity analytics drawn as layered, smoothly flowing waves.
// `analytics.events` is a list of { t: 'YYYY-MM-DD HH:mm:ss' (UTC), a: 'action text' }.

const GROUPS = [
  { key: 'other',   label: 'Other',   tone: 'amber' },
  { key: 'viewed',  label: 'Viewed',  tone: 'sky' },
  { key: 'shared',  label: 'Shared',  tone: 'violet' },
  { key: 'created', label: 'Created', tone: 'green' },
];

const groupOf = (action = '') => {
  const a = String(action).toLowerCase();
  if (/view/.test(a)) return 'viewed';
  if (/share|revok/.test(a)) return 'shared';
  if (/creat|invit|add/.test(a)) return 'created';
  return 'other';
};

const RANGES = [7, 14, 30];

const dayKey = (d) => d.toLocaleDateString('en-CA'); // YYYY-MM-DD in the viewer's timezone
const utcToDate = (t) => new Date(`${String(t).replace(' ', 'T')}Z`);

const buildDays = (events, span) => {
  const days = [];
  const index = {};
  for (let i = span - 1; i >= 0; i -= 1) {
    const d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() - i);
    const row = {
      key: dayKey(d),
      label: d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }),
      other: 0, viewed: 0, shared: 0, created: 0, total: 0,
    };
    index[row.key] = row;
    days.push(row);
  }
  (events || []).forEach((e) => {
    const row = index[dayKey(utcToDate(e.t))];
    if (!row) return;
    row[groupOf(e.a)] += 1;
    row.total += 1;
  });
  return days;
};

const toneVar = (tone) => `var(--tone-${tone})`;

// Tooltip card for the hero wave
const WaveTooltip = ({ active, payload, label }) => {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  return (
    <div className="aw-tip">
      <div className="aw-tip-head">{label}<b>{row.total}</b></div>
      {[...GROUPS].reverse().map((g) => (
        <div key={g.key} className="aw-tip-row">
          <i style={{ background: toneVar(g.tone) }} />{g.label}<span>{row[g.key]}</span>
        </div>
      ))}
    </div>
  );
};

// One stat card with its own mini wave
const StatWave = ({ icon, label, value, data, dataKey, tone }) => {
  const uid = useId().replace(/:/g, '');
  return (
    <div className="aw-stat">
      <div className="aw-stat-top">
        <span className="aw-stat-icon" style={{ background: `var(--tone-${tone}-bg)`, color: toneVar(tone) }}>{icon}</span>
        <div>
          <div className="aw-stat-value">{value}</div>
          <div className="aw-stat-label">{label}</div>
        </div>
      </div>
      <div className="aw-spark">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id={`sp-${uid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" style={{ stopColor: toneVar(tone), stopOpacity: 0.55 }} />
                <stop offset="100%" style={{ stopColor: toneVar(tone), stopOpacity: 0 }} />
              </linearGradient>
            </defs>
            <Area type="basis" dataKey={dataKey} stroke={toneVar(tone)} strokeWidth={2} fill={`url(#sp-${uid})`} isAnimationActive={false} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
};

// Flowing gradient bar
const WaveBar = ({ label, count, max, color, you }) => (
  <div className="aw-bar-row">
    <div className="aw-bar-label" title={label}>{label}{you && <span className="aw-bar-you">You</span>}</div>
    <div className="aw-bar-track">
      <div className="aw-bar-fill" style={{ width: `${max ? Math.max((count / max) * 100, 5) : 0}%`, '--bar-c': color }} />
    </div>
    <div className="aw-bar-count">{count}</div>
  </div>
);

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const ActivityWave = ({ analytics, actionTone }) => {
  const uid = useId().replace(/:/g, '');
  const [span, setSpan] = useState(14);
  const days = useMemo(() => buildDays(analytics.events, span), [analytics.events, span]);
  const hasTimeline = Array.isArray(analytics.events);

  const sum = (k) => days.reduce((n, d) => n + d[k], 0);
  const busiest = days.reduce((best, d) => (d.total > best.total ? d : best), { total: 0, label: '—' });

  const maxUser = analytics.byUser?.[0]?.count || 0;
  const maxAction = analytics.byAction?.[0]?.count || 0;

  return (
    <div className="aw">
      {/* ── Hero wave ── */}
      <section className="aw-hero">
        <svg className="aw-bg aw-bg-1" viewBox="0 0 1200 120" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 60 C150 10 300 110 450 60 S750 10 900 60 S1050 110 1200 60 V120 H0 Z" />
        </svg>
        <svg className="aw-bg aw-bg-2" viewBox="0 0 1200 120" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 70 C150 110 300 20 450 70 S750 110 900 70 S1050 20 1200 70 V120 H0 Z" />
        </svg>

        <div className="aw-hero-head">
          <div>
            <div className="aw-eyebrow"><RiPulseLine size={14} /> Activity pulse</div>
            <h3 className="aw-title">{analytics.isAdmin ? 'Organisation activity' : 'Your activity'}</h3>
            <div className="aw-meta">
              {analytics.totalLogs} events · {analytics.byAction?.length || 0} action types
              {analytics.isAdmin ? ` · ${analytics.byUser?.length || 0} members` : ''}
            </div>
          </div>
          <div className="aw-range" role="tablist" aria-label="Time range">
            {RANGES.map((r) => (
              <button key={r} type="button" role="tab" aria-selected={span === r}
                className={span === r ? 'active' : ''} onClick={() => setSpan(r)}>{r}d</button>
            ))}
          </div>
        </div>

        {hasTimeline ? (
          <>
            <div className="aw-chart">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={days} margin={{ top: 10, right: 8, left: 8, bottom: 0 }}>
                  <defs>
                    {GROUPS.map((g) => (
                      <linearGradient key={g.key} id={`hero-${uid}-${g.key}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" style={{ stopColor: toneVar(g.tone), stopOpacity: 0.7 }} />
                        <stop offset="100%" style={{ stopColor: toneVar(g.tone), stopOpacity: 0.06 }} />
                      </linearGradient>
                    ))}
                  </defs>
                  <XAxis dataKey="label" tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={28}
                    tick={{ fontSize: 11, fill: 'var(--text-muted)' }} />
                  <YAxis hide domain={[0, 'dataMax + 1']} />
                  <Tooltip content={<WaveTooltip />} cursor={{ stroke: 'var(--border-hover)', strokeDasharray: '3 3' }} />
                  {GROUPS.map((g) => (
                    <Area key={g.key} type="basis" dataKey={g.key} stackId="wave" stroke={toneVar(g.tone)} strokeWidth={2}
                      fill={`url(#hero-${uid}-${g.key})`} animationDuration={900} />
                  ))}
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <div className="aw-legend">
              {[...GROUPS].reverse().map((g) => (
                <span key={g.key}><i style={{ background: toneVar(g.tone) }} />{g.label}</span>
              ))}
              <span className="aw-peak">Busiest day · <b>{busiest.label}</b> ({busiest.total})</span>
            </div>
          </>
        ) : (
          <div className="aw-nodata">Activity timeline will appear once the latest server update is live.</div>
        )}
      </section>

      {/* ── Stat waves ── */}
      {hasTimeline && (
        <div className="aw-stats">
          <StatWave icon={<RiPulseLine size={16} />} label={`Total · last ${span} days`} value={sum('total')} data={days} dataKey="total" tone="blue" />
          <StatWave icon={<RiAddCircleLine size={16} />} label="Created" value={sum('created')} data={days} dataKey="created" tone="green" />
          <StatWave icon={<RiShareLine size={16} />} label="Shared" value={sum('shared')} data={days} dataKey="shared" tone="violet" />
          <StatWave icon={<RiEyeLine size={16} />} label="Viewed" value={sum('viewed')} data={days} dataKey="viewed" tone="sky" />
        </div>
      )}

      {/* ── Ranked lists ── */}
      <div className={`aw-lists ${analytics.isAdmin ? 'two' : ''}`}>
        {analytics.isAdmin && (
          <section className="aw-panel">
            <div className="aw-panel-title"><RiTeamLine size={14} /> Activity by member</div>
            {analytics.byUser.map((u) => (
              <WaveBar key={u.email} label={u.email === 'External' ? 'External users' : u.email} count={u.count} max={maxUser}
                color="var(--clay, var(--primary))" you={u.email === analytics.currentUserEmail} />
            ))}
          </section>
        )}
        <section className="aw-panel">
          <div className="aw-panel-title"><RiListUnordered size={14} /> Activity by action</div>
          {analytics.byAction.map((a) => (
            <WaveBar key={a.action} label={cap(a.action)} count={a.count} max={maxAction}
              color={actionTone ? actionTone(a.action).color : 'var(--clay, var(--primary))'} />
          ))}
        </section>
      </div>
    </div>
  );
};

export default ActivityWave;
