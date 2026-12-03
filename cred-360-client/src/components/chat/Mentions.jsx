import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RiAtLine, RiTeamFill } from 'react-icons/ri';
import { colorFor } from './chatUtils';

// @mentions for the team chat composer.
//   const mention = useMention({ inputRef, value, setValue, people, enabled });
//   <textarea onKeyDown={(e) => { if (mention.onKeyDown(e)) return; ... }} onSelect={mention.refresh} />
//   {mention.popover}
// `people` = [{ id, name, online }] (everyone except me). Typing "@" after a space or at the start
// opens the list; ↑ ↓ choose, Enter or Tab inserts "@Full Name ", Esc closes. @all notifies the team.

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const ALL_WORDS = ['all', 'everyone'];

// Which people a finished message mentions, for the server to notify.
// Longest names are matched first and removed, so "@Priya Sharma" never also counts as "@Priya".
export function mentionsIn(text, people) {
  let rest = String(text || '');
  const ids = [];
  [...people].filter((p) => p.name).sort((a, b) => b.name.length - a.name.length).forEach((p) => {
    const re = new RegExp(`(^|[^\\w@])@${escapeRe(p.name)}(?![\\w])`, 'gi');
    if (re.test(rest)) {
      ids.push(String(p.id));
      rest = rest.replace(re, '$1');
    }
  });
  const all = /(^|[^\w@])@(all|everyone)(?![\w])/i.test(rest);
  return { ...(ids.length ? { mentions: [...new Set(ids)] } : {}), ...(all ? { mention_all: true } : {}) };
}

export function useMention({ inputRef, value, setValue, people, enabled = true, teamSize = 0 }) {
  const [state, setState] = useState(null); // { start, end, query }
  const [index, setIndex] = useState(0);
  const listRef = useRef(null);

  const refresh = useCallback(() => {
    const el = inputRef.current;
    if (!enabled || !el || el.selectionStart !== el.selectionEnd) { setState(null); return; }
    const caret = el.selectionStart;
    const m = /(^|\s)@([^\s@]{0,30})$/.exec(el.value.slice(0, caret));
    if (!m) { setState(null); return; }
    setState((prev) => {
      const next = { start: caret - m[2].length - 1, end: caret, query: m[2] };
      if (!prev || prev.query !== next.query) setIndex(0);
      return next;
    });
  }, [inputRef, enabled]);

  // the caret has already moved when the value changes, so re-check after every edit
  useEffect(() => { refresh(); }, [value, refresh]);

  const options = useMemo(() => {
    if (!state) return [];
    const q = state.query.toLowerCase();
    const list = [];
    if (ALL_WORDS.some((w) => w.startsWith(q))) {
      list.push({ id: '__all', insert: 'all', name: 'all', sub: `Notify everyone in this team${teamSize ? ` (${teamSize})` : ''}`, all: true });
    }
    const match = (p) => !q || p.name.toLowerCase().startsWith(q) || p.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q));
    people.filter((p) => p.name && match(p))
      .sort((a, b) => (b.online === true) - (a.online === true) || a.name.localeCompare(b.name))
      .slice(0, 8)
      .forEach((p) => list.push({ id: String(p.id), insert: p.name, name: p.name, sub: p.online ? 'Online' : '', online: p.online }));
    return list;
  }, [state, people, teamSize]);

  const open = !!state && options.length > 0;
  const close = useCallback(() => setState(null), []);

  const pick = useCallback((opt) => {
    const el = inputRef.current;
    if (!state || !el || !opt) return;
    const insert = `@${opt.insert} `;
    const next = value.slice(0, state.start) + insert + value.slice(state.end);
    setValue(next);
    setState(null);
    const pos = state.start + insert.length;
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(pos, pos); });
  }, [inputRef, state, value, setValue]);

  // keep the highlighted row in view while arrowing through a long list
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [index, open]);

  // Returns true when the key was used by the picker (the composer should then ignore it).
  const onKeyDown = useCallback((e) => {
    if (!open) return false;
    if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => (i + 1) % options.length); return true; }
    if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => (i - 1 + options.length) % options.length); return true; }
    if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { e.preventDefault(); pick(options[Math.min(index, options.length - 1)]); return true; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return true; }
    return false;
  }, [open, options, index, pick, close]);

  const popover = open ? (
    <div className="chat-popover mention-pop" role="listbox" aria-label="Mention someone" ref={listRef}>
      <div className="mention-head"><RiAtLine size={13} /> Mention</div>
      {options.map((o, i) => (
        <button
          key={o.id}
          type="button"
          role="option"
          aria-selected={i === index}
          className={`mention-opt ${i === index ? 'on' : ''}`}
          onMouseDown={(e) => { e.preventDefault(); pick(o); }} // keep focus in the textarea
          onMouseEnter={() => setIndex(i)}
        >
          {o.all ? (
            <span className="mention-ava all"><RiTeamFill size={15} /></span>
          ) : (
            <span className="mention-ava" style={{ background: colorFor(o.id) }}>
              {o.name.charAt(0).toUpperCase()}
              {o.online && <i className="mention-dot" />}
            </span>
          )}
          <span className="mention-text">
            <b>{o.all ? '@all' : o.name}</b>
            {o.sub && <small>{o.sub}</small>}
          </span>
        </button>
      ))}
      <div className="mention-foot">↑ ↓ to choose · Enter to insert · Esc to close</div>
    </div>
  ) : null;

  return { open, onKeyDown, refresh, close, popover };
}
