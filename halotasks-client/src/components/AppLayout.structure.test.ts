import { describe, expect, it } from 'vitest';

// Source guard: the header's Projects button must be styled like Sign out (the header button class), not the global button look,
// which reads as a light-mode control on the themed header in every theme.
const raw = import.meta.glob('./AppLayout.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const source = raw['./AppLayout.tsx'];

describe('the personal header actions', () => {
  it('the Projects button and the Sign out button share the header button class', () => {
    const projects = source.match(/<button[^>]*onClick=\{\(\) => navigate\('\/projects'\)\}/);
    expect(projects?.[0]).toMatch(/className=\{styles\.logoutBtn\}/);
    const signOut = source.match(/<button[^>]*aria-label="Sign out"/);
    expect(signOut?.[0]).toMatch(/className=\{styles\.logoutBtn\}/);
  });
});
