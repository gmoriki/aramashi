export const PREF_STORAGE_KEY = 'aramashi:prefs:v1';
const LEGACY_PREF_KEY = 'mitooshi:prefs:v1';
export const READ_STORAGE_KEY = 'aramashi:reads:v1';
const LEGACY_READ_KEY = 'mitooshi:reads:v1';

function readMigratedStorage(primaryKey: string, legacyKey: string): string | null {
  try {
    const cur = localStorage.getItem(primaryKey);
    if (cur !== null) return cur;
    const legacy = localStorage.getItem(legacyKey);
    if (legacy !== null) {
      localStorage.setItem(primaryKey, legacy);
      localStorage.removeItem(legacyKey);
      return legacy;
    }
  } catch {}
  return null;
}

export type DisplayAxis = 'theme' | 'council';
export type DisplayPeriod = 'recent3m' | 'recent6m' | 'all';
export type DisplayDensity = 'comfortable' | 'compact';
export type DisplayThemeMode = 'light' | 'dark';

export interface UserPrefs {
  theme: DisplayThemeMode;
  density: DisplayDensity;
  hoverMode: 'popup' | 'off';
  skipLp: boolean;
  pinLpCampus?: boolean;
  hideIntroModal?: boolean;
  sidebarCollapsed?: boolean;
  sidebarWidth?: number;
  defaultAxis: DisplayAxis;
  defaultPeriod: DisplayPeriod;
}

export const DEFAULT_USER_PREFS: UserPrefs = {
  theme: 'light',
  density: 'comfortable',
  hoverMode: 'popup',
  skipLp: false,
  hideIntroModal: false,
  defaultAxis: 'theme',
  defaultPeriod: 'recent3m',
};

export function loadReadIds(): Set<string> {
  try {
    const raw = readMigratedStorage(READ_STORAGE_KEY, LEGACY_READ_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.filter((v): v is string => typeof v === 'string') : []);
  } catch {
    return new Set();
  }
}

export function loadUserPrefs(): UserPrefs {
  try {
    const raw = JSON.parse(readMigratedStorage(PREF_STORAGE_KEY, LEGACY_PREF_KEY) || '{}');
    return {
      theme: raw.theme === 'dark' ? 'dark' : 'light',
      density: raw.density === 'compact' ? 'compact' : 'comfortable',
      hoverMode: raw.hoverMode === 'off' ? 'off' : 'popup',
      skipLp: Boolean(raw.skipLp),
      pinLpCampus: Boolean(raw.pinLpCampus),
      hideIntroModal: Boolean(raw.hideIntroModal),
      ...(typeof raw.sidebarCollapsed === 'boolean' ? { sidebarCollapsed: raw.sidebarCollapsed } : {}),
      ...(typeof raw.sidebarWidth === 'number' && Number.isFinite(raw.sidebarWidth)
        ? { sidebarWidth: Math.max(200, Math.min(360, Math.round(raw.sidebarWidth))) }
        : {}),
      defaultAxis: raw.defaultAxis === 'council' ? 'council' : 'theme',
      defaultPeriod:
        raw.defaultPeriod === 'recent6m' || raw.defaultPeriod === 'all' ? raw.defaultPeriod : 'recent3m',
    };
  } catch {
    return { ...DEFAULT_USER_PREFS };
  }
}

export function saveUserPrefs(patch: Partial<UserPrefs>): UserPrefs {
  let rawExisting: Record<string, unknown> = {};
  try {
    rawExisting = JSON.parse(readMigratedStorage(PREF_STORAGE_KEY, LEGACY_PREF_KEY) || '{}') || {};
  } catch {
    rawExisting = {};
  }
  const merged: UserPrefs = {
    ...loadUserPrefs(),
    ...patch,
  };
  try {
    localStorage.setItem(
      PREF_STORAGE_KEY,
      JSON.stringify({
        ...rawExisting,
        ...merged,
      })
    );
  } catch {}
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', merged.theme);
    document.documentElement.setAttribute('data-density', merged.density);
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('aramashi-prefs-change', { detail: merged }));
  }
  return merged;
}
