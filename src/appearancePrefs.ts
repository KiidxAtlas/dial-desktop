// Device preferences shared by the main webview, Collab, and the UI preview.
import { devicePreference } from './devicePreference.ts';
export const ZOOM_STEPS = [0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5];
export type Theme = 'system' | 'light' | 'dark';

export interface AppearancePrefs {
  theme: Theme;
  /** Webview zoom; 1 is 100%. */
  zoom: number;
  /** Draw `dial-app` blocks as interactive cards; off shows their JSON. */
  cards: boolean;
  /** Draw `mermaid` blocks as diagrams and charts; off shows their source. */
  diagrams: boolean;
}

const DEFAULTS: AppearancePrefs = { theme: 'system', zoom: 1, cards: true, diagrams: true };

function parseAppearance(raw: string | null): AppearancePrefs {
  try {
    const value = raw ? JSON.parse(raw) : null;
    const theme = value?.theme;
    return {
      theme: theme === 'light' || theme === 'dark' ? theme : DEFAULTS.theme,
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
