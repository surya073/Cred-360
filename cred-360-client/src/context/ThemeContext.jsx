import React, { createContext, useContext, useEffect, useState } from 'react';
import { PALETTES, FONTS, DEFAULT_PALETTE, DEFAULT_LIGHT, DEFAULT_DARK, paletteById, fontStack } from '../utils/palettes';

const ThemeContext = createContext(null);

const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch { /* ignore */ } };

export const ThemeProvider = ({ children }) => {
  // Each preset is either light or dark; `theme` is derived from the chosen preset.
  const [palette, setPaletteState] = useState(() => paletteById(read('ks-palette') || DEFAULT_PALETTE).id);
  // '' means "use the theme's own font"
  const [font, setFontState] = useState(() => (FONTS.includes(read('ks-font')) ? read('ks-font') : ''));
  const theme = paletteById(palette).mode;

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-palette', palette);
    if (font) {
      root.style.setProperty('--font', fontStack(font));
      root.style.setProperty('--font-serif', fontStack(font));
    } else {
      root.style.removeProperty('--font');
      root.style.removeProperty('--font-serif');
    }
    write('ks-theme', theme);
    write('ks-palette', palette);
    write('ks-font', font);
    root.removeAttribute('data-style');
    root.removeAttribute('data-bg-feel');
    ['--primary', '--primary-dark', '--primary-light'].forEach(v => root.style.removeProperty(v));
    ['ks-style', 'ks-bg-feel', 'ks-primary', 'ks-primary-custom'].forEach(k => write(k, null));
  }, [theme, palette, font]);

  const setPalette = (id) => setPaletteState(paletteById(id).id);
  const setFont = (f) => setFontState(FONTS.includes(f) ? f : '');
  // Light/dark switch jumps to the default theme of the other mode (Glacier / Cobalt Edge).
  const toggleTheme = () => setPaletteState(theme === 'light' ? DEFAULT_DARK : DEFAULT_LIGHT);

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme, palette, setPalette, palettes: PALETTES, font, setFont, fonts: FONTS }}>
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = () => useContext(ThemeContext);
