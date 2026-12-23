import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Issue #82 decision: the landing-page palette dots are a session-only preview. They never pin a theme.

// One hook instance owned by a host that outlives the page, like <App> does, so leaving the page is a real unmount of HomePage only.
const shared = vi.hoisted(() => ({ current: null as null | import('../theme').UseAdaptiveThemeReturn }));
vi.mock('../App', () => ({ useTheme: () => shared.current }));

import { STORAGE_KEY_MODE, STORAGE_KEY_TIME_BASED, useAdaptiveTheme } from '../theme';
import HomePage from './HomePage';

const applied = () => document.documentElement.getAttribute('data-theme');
const dot = (label: RegExp) => screen.getByRole('button', { name: label });

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => localStorage.clear());

function Host() {
  shared.current = useAdaptiveTheme();
  const [onHomePage, setOnHomePage] = useState(true);
  return (
    <>
      <button onClick={() => setOnHomePage(false)}>leave</button>
      {onHomePage && <MemoryRouter><HomePage /></MemoryRouter>}
    </>
  );
}

const mount = () => render(<Host />);

describe('landing page palette preview', () => {
  it('labels the dots as an unsaved preview', () => {
    mount();
    expect(screen.getByRole('group', { name: 'Preview a colour palette (not saved)' })).toBeInTheDocument();
  });

  it('the caption says previews are not saved and does not claim the page adjusts to local time by itself', () => {
    mount();
    const caption = screen.getByText(/Tap a dot to preview a colour palette/);
    expect(caption).toHaveTextContent('Previews are not saved');
    expect(caption).toHaveTextContent('Time-based theme in Settings');
    expect(caption).not.toHaveTextContent(/auto-adjusts/i);
  });

  it('clicking a dot shows that palette without saving or changing any setting', () => {
    mount();
    expect(applied()).toBe('light-mono');
    fireEvent.click(dot(/Preview Night/));
    expect(applied()).toBe('night');
    expect(dot(/Preview Night/)).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem(STORAGE_KEY_MODE)).toBe('system'); // the migrated default, unchanged by the click
    expect(localStorage.getItem(STORAGE_KEY_TIME_BASED)).toBe('false');
    expect(localStorage.getItem('halotasks:theme_override')).toBeNull(); // the old pinning key is never written
  });

  it('clicking the same dot again ends the preview', () => {
    mount();
    fireEvent.click(dot(/Preview Sunset/));
    fireEvent.click(dot(/Preview Sunset/));
    expect(applied()).toBe('light-mono');
  });

  it('leaving the page ends the preview, while the saved settings stay as they were', () => {
    mount();
    fireEvent.click(dot(/Preview Midday/));
    expect(applied()).toBe('midday');
    fireEvent.click(screen.getByText('leave'));
    expect(applied()).toBe('light-mono');
    expect(localStorage.getItem(STORAGE_KEY_MODE)).toBe('system');
  });

  it('the sky scene renders for the two monochrome themes and for a previewed palette', () => {
    const view = mount();
    expect(view.container.querySelector('svg')).not.toBeNull();
    fireEvent.click(dot(/Preview Night/));
    expect(view.container.querySelector('svg')).not.toBeNull();
  });
});
