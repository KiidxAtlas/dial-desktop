// Device preferences shared by the main webview, Collab, and the UI preview.
import { devicePreference } from './devicePreference.ts';
export const ZOOM_STEPS = [0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5];
export type Theme = 'system' | 'light' | 'dark';

/** A colour theme: its own dark and light sets (palettes.css; "graphite" is styles.css's own).
 *  The swatches draw the picker's previews. */
export interface PaletteInfo {
  id: string;
  name: string;
  dark: { bg: string; surface: string; accent: string };
  light: { bg: string; surface: string; accent: string };
}
export const PALETTES: PaletteInfo[] = [
  { id: 'graphite', name: 'Graphite', dark: { bg: '#161616', surface: '#1e1e1e', accent: '#e3b341' }, light: { bg: '#f3f3f1', surface: '#e6e6e2', accent: '#9a6a00' } },
  { id: 'studio', name: 'Studio', dark: { bg: '#151917', surface: '#1c211e', accent: '#5fb08d' }, light: { bg: '#f4f5f2', surface: '#e7e9e4', accent: '#2a7152' } },
  { id: 'rust', name: 'Rust', dark: { bg: '#191615', surface: '#211d1b', accent: '#e08a5c' }, light: { bg: '#f6f4f2', surface: '#e9e5e1', accent: '#a64a25' } },
  { id: 'midnight', name: 'Midnight', dark: { bg: '#14161c', surface: '#1b1e25', accent: '#7aa2f7' }, light: { bg: '#f4f5f8', surface: '#e6e8ee', accent: '#3460c8' } },
  { id: 'plum', name: 'Plum', dark: { bg: '#18151a', surface: '#201c22', accent: '#c792dd' }, light: { bg: '#f6f4f6', surface: '#e9e5e9', accent: '#844aa3' } },
];

export interface AppearancePrefs {
  theme: Theme;
  /** Colour theme id from PALETTES. */
  palette: string;
  /** Webview zoom; 1 is 100%. */
  zoom: number;
  /** Draw `dial-app` blocks as interactive cards; off shows their JSON. */
  cards: boolean;
  /** Draw `mermaid` blocks as diagrams and charts; off shows their source. */
  diagrams: boolean;
}

const DEFAULTS: AppearancePrefs = { theme: 'system', palette: 'graphite', zoom: 1, cards: true, diagrams: true };

function parseAppearance(raw: string | null): AppearancePrefs {
  try {
    const value = raw ? JSON.parse(raw) : null;
    const theme = value?.theme;
    return {
      theme: theme === 'light' || theme === 'dark' ? theme : DEFAULTS.theme,
      palette: PALETTES.some(p => p.id === value?.palette) ? value.palette : DEFAULTS.palette,
      zoom: ZOOM_STEPS.includes(value?.zoom) ? value.zoom : DEFAULTS.zoom,
      cards: typeof value?.cards === 'boolean' ? value.cards : DEFAULTS.cards,
      diagrams: typeof value?.diagrams === 'boolean' ? value.diagrams : DEFAULTS.diagrams,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export const appearancePreference = devicePreference('dial.appearance', parseAppearance);

export function systemThemeQuery(): MediaQueryList | null {
  return typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
}

export function resolveTheme(theme: Theme, systemDark: boolean): 'light' | 'dark' {
  return theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;
}

/** Put the stored theme and colour theme on <html>, where the stylesheets read them. */
export function applyAppearanceTo(root: HTMLElement, prefs: Pick<AppearancePrefs, 'theme' | 'palette'>, systemDark: boolean) {
  root.dataset.theme = resolveTheme(prefs.theme, systemDark);
  root.dataset.palette = prefs.palette;
}
