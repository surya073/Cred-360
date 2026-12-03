import React, { useCallback, useState } from 'react';
import { RiListCheck2, RiLayoutGridLine } from 'react-icons/ri';
import '../styles/views.css';

// Row / Grid layout switch. The choice is remembered per page (localStorage key `ks-view-<key>`), so a page
// opens in the layout the person last used.
export const useViewMode = (key, fallback = 'row') => {
  const [mode, setMode] = useState(() => {
    try {
      const v = localStorage.getItem(`ks-view-${key}`);
      return v === 'grid' || v === 'row' ? v : fallback;
    } catch { return fallback; }
  });
  const set = useCallback((v) => {
    setMode(v);
    try { localStorage.setItem(`ks-view-${key}`, v); } catch { /* storage unavailable: keep it for this visit only */ }
  }, [key]);
  return [mode, set];
};

const ViewToggle = ({ value, onChange, className = '' }) => (
  <div className={`vt ${className}`} role="radiogroup" aria-label="Layout">
    <button type="button" role="radio" aria-checked={value === 'row'} className={value === 'row' ? 'on' : ''}
      onClick={() => onChange('row')} title="Row view">
      <RiListCheck2 size={16} /><span>Row</span>
    </button>
    <button type="button" role="radio" aria-checked={value === 'grid'} className={value === 'grid' ? 'on' : ''}
      onClick={() => onChange('grid')} title="Grid view">
      <RiLayoutGridLine size={16} /><span>Grid</span>
    </button>
  </div>
);

export default ViewToggle;
