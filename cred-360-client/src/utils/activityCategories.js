import {
  RiKeyLine, RiStackLine, RiShareLine, RiTimerLine, RiEyeLine, RiShieldKeyholeLine, RiFolderLine,
  RiTeamLine, RiUserSettingsLine, RiDeleteBinLine, RiSettings3Line, RiBellLine,
} from 'react-icons/ri';

// Activity log categories. `phrases` must match LOG_CATEGORIES in
// functions/cred_360_people_function/index.js (the server filters with the same lists).
// Order matters for categoryOf(): the first category whose phrases match an action wins.
export const LOG_CATEGORIES = [
  { key: 'removed',   label: 'Deleted & revoked', icon: RiDeleteBinLine,     tone: 'red',    phrases: ['deleted', 'revoked', 'removed', 'ended', 'cleared', 'declined'] },
  { key: 'sets',      label: 'Credential sets',   icon: RiStackLine,         tone: 'violet', phrases: ['credential set'] },
  { key: 'access',    label: 'Temporary access',  icon: RiTimerLine,         tone: 'amber',  phrases: ['access'] },
  { key: 'security',  label: 'Security & 2FA',    icon: RiShieldKeyholeLine, tone: 'green',  phrases: ['two-factor', '2fa', 'encrypted', 'restored', 'old password'] },
  { key: 'secrets',   label: 'Secrets viewed',    icon: RiEyeLine,           tone: 'sky',    phrases: ['viewed', 'copied', 'exported'] },
  { key: 'sharing',   label: 'Sharing',           icon: RiShareLine,         tone: 'violet', phrases: ['shared', 'share ', 'external'] },
  { key: 'passwords', label: 'Passwords',         icon: RiKeyLine,           tone: 'blue',   phrases: ['password created', 'password updated', 'password deleted', 'password restored', 'password edited', 'vault exported'] },
  { key: 'folders',   label: 'Folders',           icon: RiFolderLine,        tone: 'amber',  phrases: ['folder'] },
  { key: 'teams',     label: 'Teams',             icon: RiTeamLine,          tone: 'sky',    phrases: ['team', 'member'] },
  { key: 'users',     label: 'Users & roles',     icon: RiUserSettingsLine,  tone: 'green',  phrases: ['user ', 'role', 'invited'] },
  { key: 'system',    label: 'System',            icon: RiSettings3Line,     tone: 'sky',    phrases: ['expiry', 'migrated', 'category'] },
];

const OTHER = { key: 'other', label: 'Other', icon: RiBellLine, tone: 'sky', phrases: [] };

export function categoryOf(action) {
  const a = `${String(action || '').toLowerCase()} `;
  return LOG_CATEGORIES.find(c => c.phrases.some(p => a.includes(p))) || OTHER;
}

export const toneStyle = (tone) => ({ bg: `var(--tone-${tone}-bg)`, color: `var(--tone-${tone})` });

// Filter options for the table (label order is friendlier than match order).
export const FILTER_ORDER = ['passwords', 'sets', 'sharing', 'access', 'secrets', 'security', 'removed', 'folders', 'teams', 'users', 'system'];
export const FILTER_OPTIONS = FILTER_ORDER.map(k => ({ value: k, label: LOG_CATEGORIES.find(c => c.key === k).label }));
