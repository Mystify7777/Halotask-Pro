import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Issue #80 — searching the time zone list. The real store and zone module run; only the API and IndexedDB are replaced.

const api = vi.hoisted(() => ({ getPreferences: vi.fn(), updatePreferences: vi.fn() }));
vi.mock('../../services/userService', () => ({ userService: api }));
vi.mock('../../offline/cache', () => ({
  setCachedAuthUser: vi.fn(async () => {}),
  clearCachedAuthUser: vi.fn(async () => {}),
}));

import { useAuthStore } from '../../store/authStore';
import { listTimeZones, timeZoneMatchesQuery } from '../../utils/timeZone';
import TimeZoneSetting from './TimeZoneSetting';

const TOKEN = `${btoa('{}')}.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }))}.sig`;
const KOLKATA = listTimeZones().includes('Asia/Kolkata') ? 'Asia/Kolkata' : 'Asia/Calcutta';
const select = () => screen.getByLabelText('Time zone for task times') as HTMLSelectElement;
const search = () => screen.getByRole('searchbox', { name: 'Search time zones' }) as HTMLInputElement;
const values = () => [...select().options].map((option) => option.value);

const ready = async (timeZone: string | null = 'Asia/Kolkata') => {
  useAuthStore.getState().setAuth({ token: TOKEN, user: { id: 'a', name: 'Alice', email: 'a@x.test', timeZone } });
  api.getPreferences.mockResolvedValue({ timeZone });
  render(<TimeZoneSetting />);
  await waitFor(() => expect(select()).toBeEnabled());
};

beforeEach(() => {
  localStorage.clear();
  api.getPreferences.mockReset();
  api.updatePreferences.mockReset();
  useAuthStore.getState().clearAuth();
});
afterEach(() => {
  useAuthStore.getState().clearAuth();
  localStorage.clear();
});

describe('timeZoneMatchesQuery', () => {
  it.each([
    ['Asia/Kolkata', 'Asia/Kolkata', true],
    ['Asia/Kolkata', 'kolkata', true],
    ['Asia/Kolkata', 'INDIA', true],
    ['America/New_York', 'America/New_York', true],
    ['America/New_York', 'new york', true],
    ['America/New_York', 'new_york', true],
    ['America/New_York', 'york new', true], // words match in any order
    ['Asia/Calcutta', 'Asia/Kolkata', true], // a renamed zone is found by its modern name
    ['Europe/Kiev', 'kyiv', true],
    ['Asia/Kolkata', 'paris', false],
    ['Asia/Kolkata', '', true],
    ['Asia/Kolkata', '   ', true],
  ])('%s with %j -> %s', (zone, query, expected) => {
    expect(timeZoneMatchesQuery(zone, query)).toBe(expected);
  });
});

describe('time zone search box', () => {
  it('lists every zone until something is typed', async () => {
    await ready();
    expect(values().length).toBeGreaterThan(100);
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  it.each([
    // The runtime may list Asia/Calcutta (older ICU) or Asia/Kolkata (newer); either way these queries must reach it.
    ['Asia/Kolkata', KOLKATA],
    ['Kolkata', KOLKATA],
    ['India', KOLKATA],
    ['America/New_York', 'America/New_York'],
    ['New York', 'America/New_York'],
  ])('typing %j finds %s', async (query, expected) => {
    const user = userEvent.setup();
    await ready('UTC'); // the selection is elsewhere, so a hit proves the search put it there
    await user.type(search(), query);
    expect(values()).toContain(expected);
    expect(values().length).toBeLessThan(40);
    expect(screen.getByText(/time zones? match\./)).toBeInTheDocument();
  });

  it('narrows as the user types', async () => {
    const user = userEvent.setup();
    await ready('UTC');
    await user.type(search(), 'a');
    const afterOne = values().length;
    await user.type(search(), 'sia/kol');
    expect(values().length).toBeLessThan(afterOne);
    expect(values()).toContain(KOLKATA);
  });

  it('says so when nothing matches, and keeps the current selection', async () => {
    const user = userEvent.setup();
    await ready('Asia/Kolkata');
    await user.type(search(), 'zzzzqq');
    expect(screen.getByText('No time zones match "zzzzqq". Your current selection is unchanged.')).toBeInTheDocument();
    expect(select().value).toBe('Asia/Kolkata');
    expect(values()).toEqual(['', 'Asia/Kolkata']); // device option and the selected zone only
  });

  it('never changes the selection or the draft just by filtering', async () => {
    const user = userEvent.setup();
    await ready('Asia/Kolkata');
    await user.type(search(), 'paris');
    expect(select().value).toBe('Asia/Kolkata');
    expect(values()).toContain('Europe/Paris');
    expect(values()).toContain('Asia/Kolkata'); // still listed although it does not match
    expect(screen.queryByText(/Unsaved change/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('selecting a filtered result makes it an unsaved choice that saves as that zone', async () => {
    const user = userEvent.setup();
    await ready('Asia/Kolkata');
    api.updatePreferences.mockResolvedValue({ timeZone: 'Europe/Paris' });
    await user.type(search(), 'paris');
    await user.selectOptions(select(), 'Europe/Paris');
    expect(screen.getByText(/Unsaved change/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updatePreferences).toHaveBeenCalledWith({ timeZone: 'Europe/Paris' }));
  });

  it('a draft chosen from one search survives changing the search text', async () => {
    const user = userEvent.setup();
    await ready('Asia/Kolkata');
    await user.type(search(), 'paris');
    await user.selectOptions(select(), 'Europe/Paris');
    await user.clear(search());
    await user.type(search(), 'tokyo');
    expect(select().value).toBe('Europe/Paris');
    expect(values()).toContain('Asia/Tokyo');
  });

  it('Clear and Escape restore the full list', async () => {
    const user = userEvent.setup();
    await ready('UTC');
    const total = values().length;
    await user.type(search(), 'paris');
    expect(values().length).toBeLessThan(total);
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(search().value).toBe('');
    expect(values().length).toBe(total);

    await user.type(search(), 'paris');
    await user.keyboard('{Escape}');
    expect(search().value).toBe('');
    expect(values().length).toBe(total);
  });

  it('keeps the regional grouping while filtered, dropping empty groups', async () => {
    const user = userEvent.setup();
    await ready('UTC');
    await user.type(search(), 'kolkata');
    expect(values()).toContain(KOLKATA);
    const labels = [...select().querySelectorAll('optgroup')].map((group) => group.label);
    expect(labels).toContain('Asia');
    expect(labels).not.toContain('Pacific');
  });

  it('is reachable by keyboard before the selector', async () => {
    const user = userEvent.setup();
    await ready();
    await user.tab();
    expect(search()).toHaveFocus();
  });
});
