import { useCallback, useEffect, useState } from 'react';

// Theme model (Issues #82 and #83). Full description and precedence table: docs/theme-model.md.
//
// Two independent persisted choices:
//   mode       'system' | 'light' | 'dark'   which fixed look to use (System follows the OS)
//   timeBased  boolean                       opt in to the time-of-day palettes (default OFF)
// Plus one optional pick that only exists while timeBased is on:
//   palette    ThemeName | null              a palette chosen by hand instead of by the clock (null = Automatic)
// Precedence, highest first: a session-only preview (landing page), then timeBased (the pick, else the clock), then mode.
// The pick is cleared when Automatic is chosen and whenever timeBased is switched on or off, so leaving Time-based and
// coming back always starts on Automatic.
// The theme never reads or feeds the greeting (utils/greeting.ts uses the clock only).

/** The four time-of-day palettes. They are only ever shown by Time-based mode (or the landing-page preview). */
export type ThemeName = 'sunrise' | 'midday' | 'sunset' | 'night';
export type ThemeMode = 'system' | 'light' | 'dark';
/** The value of <html data-theme>. */
export type AppliedTheme = 'light-mono' | 'dark-mono' | ThemeName;

export interface ThemeConfig {
  name: ThemeName;
  label: string;
  emoji: string;
  hours: readonly number[];
  dotColor: string;
  timeRange: string;
}

export interface UseAdaptiveThemeReturn {
  /** What is applied to the document right now. */
  theme: AppliedTheme;
  mode: ThemeMode;
  timeBased: boolean;
  /** The palette chosen by hand while Time-based is on, or null for Automatic (by the clock). */
  palette: ThemeName | null;
  /** True when the OS currently prefers dark (meaningful in System mode). */
  systemDark: boolean;
  setMode: (mode: ThemeMode) => void;
  setTimeBased: (enabled: boolean) => void;
  /** Picks a palette by hand (only while Time-based is on; ignored otherwise); null goes back to Automatic. */
  setPalette: (palette: ThemeName | null) => void;
  /** Session-only look for the landing page; never persisted. null clears it. */
  previewTheme: ThemeName | null;
  setPreviewTheme: (theme: ThemeName | null) => void;
  themes: readonly ThemeConfig[];
}

export const THEMES: readonly ThemeConfig[] = [
  {
    name: 'sunrise',
    label: 'Sunrise',
    emoji: '🌅',
    hours: [5, 6, 7, 8, 9],
    dotColor: '#E8956D',
    timeRange: '5 AM - 10 AM',
  },
  {
    name: 'midday',
    label: 'Midday',
    emoji: '☀️',
    hours: [10, 11, 12, 13, 14, 15],
    dotColor: '#42A5F5',
    timeRange: '10 AM - 4 PM',
  },
  {
    name: 'sunset',
    label: 'Sunset',
    emoji: '🌇',
    hours: [16, 17, 18, 19, 20],
    dotColor: '#C2522A',
    timeRange: '4 PM - 9 PM',
  },
  {
    name: 'night',
    label: 'Night',
    emoji: '🌙',
    hours: [21, 22, 23, 0, 1, 2, 3, 4],
    dotColor: '#3949AB',
    timeRange: '9 PM - 5 AM',
  },
] as const;

export const STORAGE_KEY_MODE = 'halotasks:theme_mode';
export const STORAGE_KEY_TIME_BASED = 'halotasks:theme_time_based';
export const STORAGE_KEY_PALETTE = 'halotasks:theme_palette';
// Read only to migrate returning users; never written any more.
export const LEGACY_KEY_OVERRIDE = 'halotasks:theme_override';
export const LEGACY_KEY_ADAPTIVE = 'halotasks:theme_adaptive';

const THEME_COLORS: Record<AppliedTheme, string> = {
  'light-mono': '#262626',
  'dark-mono': '#0A0A0A',
  sunrise: '#C8623A',
  midday: '#1565C0',
  sunset: '#6D2610',
  night: '#0D0D22',
};

const DARK_QUERY = '(prefers-color-scheme: dark)';

export function getThemeForHour(hour: number): ThemeName {
  for (const theme of THEMES) {
    if (theme.hours.includes(hour)) {
      return theme.name;
    }
  }

  return 'sunrise';
}

export function getCurrentAutoTheme(): ThemeName {
  return getThemeForHour(new Date().getHours());
}

/** The single precedence rule. Pure: every input is explicit, so it is testable without a DOM or a clock. */
export function resolveTheme(input: {
  mode: ThemeMode;
  timeBased: boolean;
  systemDark: boolean;
  hour: number;
  palette?: ThemeName | null;
}): AppliedTheme {
  if (input.timeBased) return input.palette ?? getThemeForHour(input.hour);
  if (input.mode === 'light') return 'light-mono';
  if (input.mode === 'dark') return 'dark-mono';
  return input.systemDark ? 'dark-mono' : 'light-mono';
}

export interface StoredThemePreference {
  mode: ThemeMode;
  timeBased: boolean;
  /** Only ever set while timeBased is true. */
  palette: ThemeName | null;
}

const isPalette = (value: string | null): value is ThemeName => THEMES.some((theme) => theme.name === value);

const isMode = (value: string | null): value is ThemeMode => value === 'system' || value === 'light' || value === 'dark';

/**
 * Reads the saved choice. The new keys win. If NEITHER exists the person is either new or has not used the new settings,
 * so the legacy keys decide (the same rules are in the inline script in index.html; a test keeps them identical):
 *   a pinned coloured theme   -> night becomes Dark, sunrise/midday/sunset become Light, Time-based off
 *   an explicit adaptive=true -> System with Time-based ON (they switched it on themselves)
 *   anything else             -> System with Time-based OFF (the old silent default is no longer silently on)
 */
export function readStoredThemePreference(storage: Pick<Storage, 'getItem'>): StoredThemePreference {
  const read = (key: string): string | null => {
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  };

  const rawMode = read(STORAGE_KEY_MODE);
  const rawTimeBased = read(STORAGE_KEY_TIME_BASED);
  if (rawMode === null && rawTimeBased === null) {
    const override = read(LEGACY_KEY_OVERRIDE);
    if (override === 'night') return { mode: 'dark', timeBased: false, palette: null };
    if (override === 'sunrise' || override === 'midday' || override === 'sunset') return { mode: 'light', timeBased: false, palette: null };
    return { mode: 'system', timeBased: read(LEGACY_KEY_ADAPTIVE) === 'true', palette: null };
  }

  const timeBased = rawTimeBased === 'true';
  const rawPalette = read(STORAGE_KEY_PALETTE);
  // A saved pick counts only while Time-based is on and only if it names a real palette.
  return { mode: isMode(rawMode) ? rawMode : 'system', timeBased, palette: timeBased && isPalette(rawPalette) ? rawPalette : null };
}

export function applyThemeToDocument(theme: AppliedTheme): void {
  document.documentElement.setAttribute('data-theme', theme);

  let metaThemeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!metaThemeColor) {
    metaThemeColor = document.createElement('meta');
    metaThemeColor.name = 'theme-color';
    document.head.appendChild(metaThemeColor);
  }

  metaThemeColor.content = THEME_COLORS[theme];
}

const prefersDark = (): boolean => {
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia(DARK_QUERY).matches;
  } catch {
    return false;
  }
};

const msUntilNextHour = (now: Date): number => {
  const next = new Date(now.getTime());
  next.setHours(next.getHours() + 1, 0, 0, 0);
  return Math.max(1, next.getTime() - now.getTime());
};

export function useAdaptiveTheme(): UseAdaptiveThemeReturn {
  // Migrate once: after this the new keys exist, so the legacy ones are never consulted again.
  const [stored] = useState<StoredThemePreference>(() => {
    const preference = readStoredThemePreference(localStorage);
    try {
      if (localStorage.getItem(STORAGE_KEY_MODE) === null && localStorage.getItem(STORAGE_KEY_TIME_BASED) === null) {
        localStorage.setItem(STORAGE_KEY_MODE, preference.mode);
        localStorage.setItem(STORAGE_KEY_TIME_BASED, preference.timeBased ? 'true' : 'false');
      }
    } catch {
      // storage unavailable: the choice simply lasts for this page view
    }
    return preference;
  });

  const [mode, setModeState] = useState<ThemeMode>(stored.mode);
  const [timeBased, setTimeBasedState] = useState<boolean>(stored.timeBased);
  const [palette, setPaletteState] = useState<ThemeName | null>(stored.palette);
  const [systemDark, setSystemDark] = useState<boolean>(prefersDark);
  const [hour, setHour] = useState<number>(() => new Date().getHours());
  const [previewTheme, setPreviewTheme] = useState<ThemeName | null>(null);

  // The OS preference is tracked in every mode, so switching to System later is instant and already correct.
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(DARK_QUERY);
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    setSystemDark(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  // Only Time-based looks at the clock: wake at the next hour boundary (every palette edge is a whole hour) and when a
  // sleeping tab or laptop comes back. Off, there is no timer at all.
  useEffect(() => {
    if (!timeBased) return;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => setHour(new Date().getHours());
    const schedule = () => {
      timer = setTimeout(() => {
        refresh();
        schedule();
      }, msUntilNextHour(new Date()));
    };
    refresh();
    schedule();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [timeBased]);

  // Another tab changed the saved choice: follow it, so two open tabs never disagree.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== STORAGE_KEY_MODE && event.key !== STORAGE_KEY_TIME_BASED && event.key !== STORAGE_KEY_PALETTE) return;
      const next = readStoredThemePreference(localStorage);
      setModeState(next.mode);
      setTimeBasedState(next.timeBased);
      setPaletteState(next.palette);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const resolved = resolveTheme({ mode, timeBased, systemDark, hour, palette });
  const activeTheme: AppliedTheme = previewTheme ?? resolved;

  useEffect(() => {
    applyThemeToDocument(activeTheme);
  }, [activeTheme]);

  const setMode = useCallback((next: ThemeMode) => {
    setModeState(next);
    try {
      localStorage.setItem(STORAGE_KEY_MODE, next);
    } catch {
      // ignore storage errors
    }
  }, []);

  const setTimeBased = useCallback((enabled: boolean) => {
    setTimeBasedState(enabled);
    setPaletteState(null); // switching Time-based on or off always starts (or ends) on Automatic
    if (enabled) setHour(new Date().getHours()); // the palette for right now, not for the last tick
    try {
      localStorage.setItem(STORAGE_KEY_TIME_BASED, enabled ? 'true' : 'false');
      localStorage.removeItem(STORAGE_KEY_PALETTE);
    } catch {
      // ignore storage errors
    }
  }, []);

  const setPalette = useCallback(
    (next: ThemeName | null) => {
      if (!timeBased) return;
      setPaletteState(next);
      if (next === null) setHour(new Date().getHours());
      try {
        if (next === null) localStorage.removeItem(STORAGE_KEY_PALETTE);
        else localStorage.setItem(STORAGE_KEY_PALETTE, next);
      } catch {
        // ignore storage errors
      }
    },
    [timeBased],
  );

  return {
    theme: activeTheme,
    mode,
    timeBased,
    palette,
    setPalette,
    systemDark,
    setMode,
    setTimeBased,
    previewTheme,
    setPreviewTheme,
    themes: THEMES,
  };
}
