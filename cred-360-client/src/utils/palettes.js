// The 12 Cred360 theme presets. Colours live in styles/palettes.css (generated); `mode` is light/dark.
export const PALETTES = [
  { id: 'obsidian', name: 'Obsidian Luxe', style: 'Premium dark', mode: 'dark', font: 'Inter', swatch: ['#111318', '#252B35', '#C6A66B'] },
  { id: 'glacier', name: 'Glacier', style: 'Clean modern light', mode: 'light', font: 'Inter', swatch: ['#F1F6FA', '#E7EFF5', '#3686B8'] },
  { id: 'amethyst', name: 'Royal Amethyst', style: 'Elegant creative dark', mode: 'dark', font: 'Plus Jakarta Sans', swatch: ['#171426', '#30294A', '#A78BFA'] },
  { id: 'nordic', name: 'Nordic Frost', style: 'Minimal professional', mode: 'light', font: 'DM Sans', swatch: ['#E9EEF0', '#F5F8F8', '#527C86'] },
  { id: 'forest', name: 'Forest Elite', style: 'Natural premium dark', mode: 'dark', font: 'Manrope', swatch: ['#13251E', '#294536', '#91B89A'] },
  { id: 'copper', name: 'Copper Bloom', style: 'Warm contemporary', mode: 'light', font: 'DM Sans', swatch: ['#F5EDE5', '#EDE0D3', '#B96E48'] },
  { id: 'cobalt', name: 'Cobalt Edge', style: 'Corporate bold dark', mode: 'dark', font: 'Inter', swatch: ['#101D38', '#24385D', '#5B91FF'] },
  { id: 'solar', name: 'Solar Flare', style: 'Energetic modern dark', mode: 'dark', font: 'Plus Jakarta Sans', swatch: ['#211A16', '#403026', '#F2A34A'] },
  { id: 'rose', name: 'Rose Quartz', style: 'Soft elegant', mode: 'light', font: 'Plus Jakarta Sans', swatch: ['#F8EEF1', '#F1E1E8', '#C66F91'] },
  { id: 'carbon', name: 'Carbon Minimal', style: 'Monochrome dark', mode: 'dark', font: 'IBM Plex Sans', swatch: ['#171717', '#303030', '#D4D4D4'] },
  { id: 'oceanic', name: 'Oceanic', style: 'Calm technology dark', mode: 'dark', font: 'DM Sans', swatch: ['#10252C', '#234650', '#42C5B4'] },
  { id: 'pulse', name: 'Electric Pulse', style: 'Futuristic technology dark', mode: 'dark', font: 'Space Grotesk', swatch: ['#10101C', '#29273C', '#B4F34B'] },
];
export const DEFAULT_PALETTE = 'cobalt';
export const DEFAULT_LIGHT = 'glacier';
export const DEFAULT_DARK = 'cobalt';
export const paletteById = (id) => PALETTES.find(p => p.id === id) || PALETTES[0];
// Independent font choice ('' = use the theme's own font).
export const FONTS = ['Inter', 'Plus Jakarta Sans', 'Manrope', 'DM Sans', 'Space Grotesk', 'IBM Plex Sans', 'Outfit', 'Lato'];
export const fontStack = (n) => `'${n}', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`;
