// One look and one motion for every tab / segmented control in the app: a single thumb that
// slides to whichever option is active (like a toggle). Pages keep their own markup; this only
// measures the active child of each tab group and publishes its box as CSS variables that
// styles/slider-tabs.css turns into the moving thumb.
const GROUPS = '.pw-tabs, .log-tabs, .eu-filter-tabs, .nx-pills, .share-type-tabs, .theme-toggle-row, .settings-sidebar';
const ACTIVE = ':scope > .active, :scope > .on';

const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver((entries) => entries.forEach(e => place(e.target.closest ? (e.target.matches(GROUPS) ? e.target : e.target.closest(GROUPS)) : null))) : null;
const seen = new WeakSet();

function place(group) {
  if (!group || !group.isConnected) return;
  const a = group.querySelector(ACTIVE);
  if (!a || !a.offsetWidth) { group.classList.remove('st-has'); return; }
  group.style.setProperty('--st-x', `${a.offsetLeft}px`);
  group.style.setProperty('--st-y', `${a.offsetTop}px`);
  group.style.setProperty('--st-w', `${a.offsetWidth}px`);
  group.style.setProperty('--st-h', `${a.offsetHeight}px`);
  if (!group.classList.contains('st-has')) {
    // first placement jumps into position; later ones glide
    group.classList.add('st-has', 'st-still');
    requestAnimationFrame(() => requestAnimationFrame(() => group.classList.remove('st-still')));
  }
}

function adopt(group) {
  if (!seen.has(group)) {
    seen.add(group);
    group.classList.add('st');
    if (ro) ro.observe(group);
  }
  if (ro) Array.from(group.children).forEach(c => ro.observe(c));
  place(group);
}

let queued = false;
function scan() {
  queued = false;
  document.querySelectorAll(GROUPS).forEach(adopt);
}
const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(scan); } };

export function initSlidingTabs() {
  if (typeof document === 'undefined' || initSlidingTabs.done) return;
  initSlidingTabs.done = true;
  new MutationObserver(schedule).observe(document.body, {
    subtree: true, childList: true, attributes: true, attributeFilter: ['class'],
  });
  window.addEventListener('resize', schedule);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(schedule);
  schedule();
}
