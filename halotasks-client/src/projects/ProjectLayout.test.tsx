import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useAuthStore } from '../store/authStore';
import ProjectLayout from './ProjectLayout';
import { resetAuth, signIn } from './testSupport';

// The frame around every /projects page (Issue #84): the Personal-style brand header with a workspace switcher and Projects navigation.
const nodeFs = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (path: string, encoding: 'utf8') => string };

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/projects" element={<ProjectLayout />}>
          <Route index element={<h1>Projects page</h1>} />
          <Route path="work" element={<h1>My Work page</h1>} />
          <Route path=":projectId" element={<h1>One project page</h1>} />
        </Route>
        <Route path="/dashboard" element={<p>the personal dashboard</p>} />
        <Route path="/login" element={<p>the sign-in page</p>} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => resetAuth());
afterEach(() => resetAuth());

describe('ProjectLayout', () => {
  it('shows a Personal | Projects switcher with Projects marked as the current workspace', () => {
    renderAt('/projects');
    const workspace = screen.getByRole('navigation', { name: 'Workspace' });
    const personal = within(workspace).getByRole('link', { name: 'Personal' });
    const projects = within(workspace).getByRole('link', { name: 'Projects' });
    expect(personal.getAttribute('href')).toBe('/dashboard');
    expect(projects.getAttribute('href')).toBe('/projects');
    expect(projects.getAttribute('aria-current')).toBe('true');
    expect(personal.getAttribute('aria-current')).toBeNull();
  });

  it('Personal goes back to the personal dashboard without typing a route', () => {
    renderAt('/projects/work');
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Workspace' })).getByRole('link', { name: 'Personal' }));
    expect(screen.getByText('the personal dashboard')).toBeTruthy();
  });

  it('has All projects and My Work navigation, and marks the one you are on', () => {
    const { unmount } = renderAt('/projects');
    let nav = screen.getByRole('navigation', { name: 'Projects navigation' });
    expect(within(nav).getByRole('link', { name: 'All projects' }).getAttribute('href')).toBe('/projects');
    expect(within(nav).getByRole('link', { name: 'My Work' }).getAttribute('href')).toBe('/projects/work');
    expect(within(nav).getByRole('link', { name: 'All projects' }).getAttribute('aria-current')).toBe('page');
    expect(within(nav).getByRole('link', { name: 'My Work' }).getAttribute('aria-current')).toBeNull();
    unmount();

    renderAt('/projects/work');
    nav = screen.getByRole('navigation', { name: 'Projects navigation' });
    expect(within(nav).getByRole('link', { name: 'My Work' }).getAttribute('aria-current')).toBe('page');
    expect(within(nav).getByRole('link', { name: 'All projects' }).getAttribute('aria-current')).toBeNull();
  });

  it('marks neither as current on a single project page', () => {
    renderAt(`/projects/${'a'.repeat(24)}`);
    const nav = screen.getByRole('navigation', { name: 'Projects navigation' });
    expect(within(nav).getByRole('link', { name: 'All projects' }).getAttribute('aria-current')).toBeNull();
    expect(within(nav).getByRole('link', { name: 'My Work' }).getAttribute('aria-current')).toBeNull();
  });

  it('renders the page inside it and adds no heading of its own, so each page keeps the only h1', () => {
    renderAt('/projects');
    expect(screen.getAllByRole('heading')).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Projects page' })).toBeTruthy();
    expect(screen.getByRole('main')).toContainElement(screen.getByRole('heading', { level: 1 }));
  });

  it('has no sync status line: changes to projects are not saved for later', () => {
    renderAt('/projects');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/sync/i)).toBeNull();
  });

  it('shows who is signed in and signs out to the login page', () => {
    signIn('a');
    renderAt('/projects');
    expect(screen.getByText('User a')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(screen.getByText('the sign-in page')).toBeTruthy();
    expect(useAuthStore.getState().token).toBeNull();
  });

  it('still offers Sign out when no name is known', () => {
    renderAt('/projects');
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(screen.queryByText(/^User /)).toBeNull();
  });
});

describe('ProjectLayout styles', () => {
  const css = readFileSync('src/projects/projects.module.css', 'utf8').replace(/\r\n/g, '\n');
  const rule = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    if (start < 0) throw new Error(`no ${selector} rule`);
    return css.slice(start, css.indexOf('}', start));
  };

  it('uses the shared content width, centred', () => {
    expect(rule('.main')).toContain('max-width: var(--content-width)');
    expect(rule('.main')).toContain('margin-inline: auto');
    expect(rule('.main')).not.toMatch(/max-width:\s*\d/);
  });

  it('draws the header from theme tokens only, never a fixed brand colour', () => {
    const header = css.slice(css.indexOf('.titleImage'), css.indexOf('.notice {'));
    expect(header).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(header).toContain('var(--color-header-text)');
  });

  it('lets the switcher and navigation take their own rows on a phone', () => {
    const mobile = css.slice(css.indexOf('@media (max-width: 767px)'));
    expect(mobile).toContain('.switch, .nav { flex-basis: 100%; }');
  });
});
