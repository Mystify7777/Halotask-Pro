import { describe, expect, it } from 'vitest';
import {
  getThemeForHour,
  LEGACY_KEY_ADAPTIVE,
  LEGACY_KEY_OVERRIDE,
  readStoredThemePreference,
  resolveTheme,
  STORAGE_KEY_MODE,
  STORAGE_KEY_PALETTE,
  STORAGE_KEY_TIME_BASED,
  THEMES,
  type ThemeMode,
} from './theme';

// Issues #82 and #83 — the pure parts of the theme model: precedence, the hour table, and reading saved choices.

const store = (entries: Record<string, string>) => ({ getItem: (key: string) => (key in entries ? entries[key] : null) });

describe('resolveTheme precedence', () => {
  const hours = [0, 4, 5, 9, 10, 15, 16, 20, 21, 23];

  it.each([true, false])('System follows the OS (dark=%s) and ignores the clock', (systemDark) => {
    for (const hour of hours) {
      expect(resolveTheme({ mode: 'system', timeBased: false, systemDark, hour })).toBe(systemDark ? 'dark-mono' : 'light-mono');
    }
  });

  it('Light and Dark are fixed whatever the OS and the clock say', () => {
    for (const systemDark of [true, false]) {
      for (const hour of hours) {
        expect(resolveTheme({ mode: 'light', timeBased: false, systemDark, hour })).toBe('light-mono');
        expect(resolveTheme({ mode: 'dark', timeBased: false, systemDark, hour })).toBe('dark-mono');
      }
    }
  });

  it('Time-based, when on, wins over every mode and over the OS', () => {
    for (const mode of ['system', 'light', 'dark'] as ThemeMode[]) {
      for (const systemDark of [true, false]) {
        expect(resolveTheme({ mode, timeBased: true, systemDark, hour: 12 })).toBe('midday');
        expect(resolveTheme({ mode, timeBased: true, systemDark, hour: 23 })).toBe('night');
      }
    }
  });

  it('Time-based off, daytime and night: the fixed choice stays authoritative', () => {
    expect(resolveTheme({ mode: 'dark', timeBased: false, systemDark: false, hour: 12 })).toBe('dark-mono');
    expect(resolveTheme({ mode: 'light', timeBased: false, systemDark: true, hour: 23 })).toBe('light-mono');
  });
});

describe('time-of-day palettes', () => {
  it.each([
    [4, 'night'], [5, 'sunrise'], [9, 'sunrise'], [10, 'midday'], [15, 'midday'],
    [16, 'sunset'], [20, 'sunset'], [21, 'night'], [0, 'night'],
  ])('hour %i -> %s', (hour, expected) => {
    expect(getThemeForHour(hour)).toBe(expected);
  });

  it('covers all 24 hours exactly once', () => {
    const all = THEMES.flatMap((theme) => [...theme.hours]).sort((a, b) => a - b);
    expect(all).toEqual(Array.from({ length: 24 }, (_, hour) => hour));
  });
});

describe('readStoredThemePreference', () => {
  it('a new user (nothing saved) gets System with Time-based OFF', () => {
    expect(readStoredThemePreference(store({}))).toEqual({ mode: 'system', timeBased: false, palette: null });
  });

  it('saved choices are returned as saved', () => {
    expect(readStoredThemePreference(store({ [STORAGE_KEY_MODE]: 'dark', [STORAGE_KEY_TIME_BASED]: 'true' }))).toEqual({ mode: 'dark', timeBased: true, palette: null });
    expect(readStoredThemePreference(store({ [STORAGE_KEY_MODE]: 'light', [STORAGE_KEY_TIME_BASED]: 'false' }))).toEqual({ mode: 'light', timeBased: false, palette: null });
  });

  it('an unknown or half-saved value falls back safely', () => {
    expect(readStoredThemePreference(store({ [STORAGE_KEY_MODE]: 'purple' }))).toEqual({ mode: 'system', timeBased: false, palette: null });
    expect(readStoredThemePreference(store({ [STORAGE_KEY_TIME_BASED]: 'true' }))).toEqual({ mode: 'system', timeBased: true, palette: null });
    expect(readStoredThemePreference(store({ [STORAGE_KEY_MODE]: 'dark' }))).toEqual({ mode: 'dark', timeBased: false, palette: null });
  });

  describe('returning users (legacy keys, no new keys)', () => {
    it.each([
      ['night', { mode: 'dark', timeBased: false, palette: null }],
      ['sunrise', { mode: 'light', timeBased: false, palette: null }],
      ['midday', { mode: 'light', timeBased: false, palette: null }],
      ['sunset', { mode: 'light', timeBased: false, palette: null }],
    ])('pinned %s -> %j', (pinned, expected) => {
      expect(readStoredThemePreference(store({ [LEGACY_KEY_OVERRIDE]: pinned }))).toEqual(expected);
    });

    it('a pin wins over an explicit adaptive=true, as it always did', () => {
      expect(readStoredThemePreference(store({ [LEGACY_KEY_OVERRIDE]: 'night', [LEGACY_KEY_ADAPTIVE]: 'true' }))).toEqual({ mode: 'dark', timeBased: false, palette: null });
    });

    it('never touched Settings (no keys) -> System, not silently time-based', () => {
      expect(readStoredThemePreference(store({}))).toEqual({ mode: 'system', timeBased: false, palette: null });
    });

    it('explicit adaptive=true (they switched it on themselves) -> Time-based stays on', () => {
      expect(readStoredThemePreference(store({ [LEGACY_KEY_ADAPTIVE]: 'true' }))).toEqual({ mode: 'system', timeBased: true, palette: null });
    });

    it('adaptive=false without a pin -> System, Time-based off', () => {
      expect(readStoredThemePreference(store({ [LEGACY_KEY_ADAPTIVE]: 'false' }))).toEqual({ mode: 'system', timeBased: false, palette: null });
    });

    it('an unknown pinned value is ignored', () => {
      expect(readStoredThemePreference(store({ [LEGACY_KEY_OVERRIDE]: 'day' }))).toEqual({ mode: 'system', timeBased: false, palette: null });
    });

    it('new keys take priority over legacy ones', () => {
      expect(
        readStoredThemePreference(store({ [STORAGE_KEY_MODE]: 'light', [STORAGE_KEY_TIME_BASED]: 'false', [LEGACY_KEY_OVERRIDE]: 'night' })),
      ).toEqual({ mode: 'light', timeBased: false, palette: null });
    });
  });

  it('survives storage that throws', () => {
    const broken = { getItem: () => { throw new Error('denied'); } };
    expect(readStoredThemePreference(broken)).toEqual({ mode: 'system', timeBased: false, palette: null });
  });
});

describe('a palette picked by hand (Time-based only)', () => {
  it('beats the clock while Time-based is on, and never applies while it is off', () => {
    expect(resolveTheme({ mode: 'system', timeBased: true, systemDark: false, hour: 12, palette: 'night' })).toBe('night');
    expect(resolveTheme({ mode: 'system', timeBased: true, systemDark: false, hour: 12, palette: null })).toBe('midday');
    expect(resolveTheme({ mode: 'dark', timeBased: false, systemDark: false, hour: 12, palette: 'night' })).toBe('dark-mono');
  });

  const store = (values: Record<string, string>) => ({ getItem: (key: string) => values[key] ?? null });

  it('is read only with Time-based on and only if it names a real palette', () => {
    const on = { [STORAGE_KEY_MODE]: 'system', [STORAGE_KEY_TIME_BASED]: 'true' };
    expect(readStoredThemePreference(store({ ...on, [STORAGE_KEY_PALETTE]: 'sunset' })).palette).toBe('sunset');
    expect(readStoredThemePreference(store({ ...on, [STORAGE_KEY_PALETTE]: 'purple' })).palette).toBeNull();
    expect(readStoredThemePreference(store({ [STORAGE_KEY_MODE]: 'system', [STORAGE_KEY_TIME_BASED]: 'false', [STORAGE_KEY_PALETTE]: 'sunset' })).palette).toBeNull();
  });
});
