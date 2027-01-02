import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import indexHtml from '../index.html?raw';
import {
  LEGACY_KEY_ADAPTIVE,
  LEGACY_KEY_OVERRIDE,
  readStoredThemePreference,
  resolveTheme,
  STORAGE_KEY_MODE,
  STORAGE_KEY_PALETTE,
  STORAGE_KEY_TIME_BASED,
} from './theme';

// Issue #83 (no flicker at startup): index.html sets data-theme before React loads. That script cannot import the app code, so
// this test runs it for a grid of saved states, OS preferences and hours and demands the same answer as the TypeScript rules.

const script = (() => {
  const match = indexHtml.match(/<script>([\s\S]*?)<\/script>/);
  if (!match) throw new Error('inline theme script not found in index.html');
  return match[1];
})();

const setMatchMedia = (dark: boolean) => {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('dark') ? dark : false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
};

const runScript = () => new Function(script)();

const savedStates: Record<string, string>[] = [
  {},
  { [STORAGE_KEY_MODE]: 'system', [STORAGE_KEY_TIME_BASED]: 'false' },
  { [STORAGE_KEY_MODE]: 'light', [STORAGE_KEY_TIME_BASED]: 'false' },
  { [STORAGE_KEY_MODE]: 'dark', [STORAGE_KEY_TIME_BASED]: 'false' },
  { [STORAGE_KEY_MODE]: 'system', [STORAGE_KEY_TIME_BASED]: 'true' },
  { [STORAGE_KEY_MODE]: 'dark', [STORAGE_KEY_TIME_BASED]: 'true' },
  { [STORAGE_KEY_MODE]: 'system', [STORAGE_KEY_TIME_BASED]: 'true', [STORAGE_KEY_PALETTE]: 'night' },
  { [STORAGE_KEY_MODE]: 'dark', [STORAGE_KEY_TIME_BASED]: 'true', [STORAGE_KEY_PALETTE]: 'sunrise' },
  { [STORAGE_KEY_MODE]: 'system', [STORAGE_KEY_TIME_BASED]: 'true', [STORAGE_KEY_PALETTE]: 'purple' },
  { [STORAGE_KEY_MODE]: 'light', [STORAGE_KEY_TIME_BASED]: 'false', [STORAGE_KEY_PALETTE]: 'night' },
  { [STORAGE_KEY_MODE]: 'bogus' },
  { [STORAGE_KEY_TIME_BASED]: 'true' },
  { [LEGACY_KEY_OVERRIDE]: 'night' },
  { [LEGACY_KEY_OVERRIDE]: 'sunrise' },
  { [LEGACY_KEY_OVERRIDE]: 'midday' },
  { [LEGACY_KEY_OVERRIDE]: 'sunset' },
  { [LEGACY_KEY_OVERRIDE]: 'night', [LEGACY_KEY_ADAPTIVE]: 'true' },
  { [LEGACY_KEY_OVERRIDE]: 'nonsense' },
  { [LEGACY_KEY_ADAPTIVE]: 'true' },
  { [LEGACY_KEY_ADAPTIVE]: 'false' },
];

describe('the inline startup script in index.html', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.head.innerHTML = '<meta name="theme-color" content="#262626" />';
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  it('makes the same choice as the TypeScript rules for every saved state, OS preference and hour', () => {
    let checked = 0;
    for (const saved of savedStates) {
      for (const dark of [false, true]) {
        for (const hour of [0, 4, 5, 9, 10, 15, 16, 20, 21, 23]) {
          localStorage.clear();
          for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value);
          setMatchMedia(dark);
          vi.setSystemTime(new Date(2026, 11, 20, hour, 30, 0));
          document.documentElement.removeAttribute('data-theme');

          runScript();

          const preference = readStoredThemePreference(localStorage);
          const expected = resolveTheme({ ...preference, systemDark: dark, hour });
          expect(document.documentElement.getAttribute('data-theme'), `${JSON.stringify(saved)} dark=${dark} hour=${hour}`).toBe(expected);
          checked += 1;
        }
      }
    }
    expect(checked).toBe(savedStates.length * 2 * 10);
  });

  it('updates the browser theme-color to match', () => {
    localStorage.setItem(STORAGE_KEY_MODE, 'dark');
    localStorage.setItem(STORAGE_KEY_TIME_BASED, 'false');
    setMatchMedia(false);
    runScript();
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#0A0A0A');
  });

  it('is read-only: it never writes storage', () => {
    localStorage.setItem(LEGACY_KEY_OVERRIDE, 'night');
    setMatchMedia(false);
    runScript();
    expect(localStorage.getItem(STORAGE_KEY_MODE)).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY_TIME_BASED)).toBeNull();
  });

  it('does not throw when storage or matchMedia is unavailable', () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    // @ts-expect-error simulate an old browser
    window.matchMedia = undefined;
    expect(() => runScript()).not.toThrow();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light-mono');
    getItem.mockRestore();
  });

  it('the initial HTML meta theme-color is the light default, matching the no-JavaScript fallback', () => {
    expect(indexHtml).toContain('<meta name="theme-color" content="#262626" />');
  });
});
