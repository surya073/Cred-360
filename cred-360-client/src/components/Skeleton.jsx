import React from 'react';

// Loading placeholders that share one shimmer (styles/skeletons.css).
//   <Num loading={loading}>{items.length}</Num>   number, or a small shimmer pill while loading
//   <Skel w={120} h={12} />                        any block

export const Skel = ({ w = '100%', h = 12, r, className = '', style }) => (
  <span
    className={`skel ${className}`.trim()}
    style={{ width: w, height: h, borderRadius: r, ...style }}
    aria-hidden="true"
  />
);

export const Num = ({ loading, children, w = '1.6em' }) => (
  loading ? <Skel className="skel-num" w={w} h="0.8em" /> : <>{children}</>
);

// A row of grid cards shaped like the app's vc-card (used while a card grid loads).
export const SkelCards = ({ count = 4 }) => (
  <div className="vc-grid" aria-busy="true" aria-label="Loading">
    {Array.from({ length: count }).map((_, i) => (
      <div key={i} className="vc-card skel-card">
        <div className="skel-card-head">
          <Skel w={38} h={38} r="50%" />
          <div className="skel-card-title">
            <Skel w="60%" h={13} />
            <Skel w="80%" h={10} />
          </div>
        </div>
        {[0, 1, 2, 3].map((k) => (
          <div key={k} className="skel-card-row"><Skel w="30%" h={10} /><Skel w="35%" h={10} /></div>
        ))}
      </div>
    ))}
  </div>
);

export default Skel;
