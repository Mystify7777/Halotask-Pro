import { describe, expect, it } from 'vitest';

// Style contract of the Projects pages (Issue #84). Vitest blanks CSS imports, so the stylesheet is read as text.
const read = async (): Promise<string> => {
  const nodeFs = 'node:fs';
  const fs = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (path: string, encoding: string) => string };
  return fs.readFileSync('src/projects/projects.module.css', 'utf8');
};
const rule = (css: string, selector: string): string => {
  const start = css.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`no rule for ${selector}`);
  return css.slice(start, css.indexOf('}', start));
};

describe('the Projects shape scale', () => {
  it('is small: 6px for surfaces, 4px for controls and badges', async () => {
    const css = await read();
    expect(css).toMatch(/--pr-radius:\s*6px;/);
    expect(css).toMatch(/--pr-radius-sm:\s*4px;/);
  });

  it('every border-radius uses that scale: no pills, no global radius tokens, no one-off sizes', async () => {
    const css = await read();
    const declared = [...css.matchAll(/border-radius:\s*([^;]+);/g)].map((m) => (m[1] ?? '').trim());
    expect(declared.length).toBeGreaterThan(20);
    const allowed = /^(var\(--pr-radius(-sm)?\)|calc\(var\(--pr-radius-sm\) - \d+px\)|0|50%)$/;
    expect(declared.filter((value) => !allowed.test(value))).toEqual([]);
  });

  it('the shell makes inputs, selects, textareas and buttons follow it, over the global 12px', async () => {
    const css = await read();
    expect(css).toMatch(/\.shell input, \.shell select, \.shell textarea, \.shell button, \.shell button\[data-variant\] \{ border-radius: var\(--pr-radius-sm\); \}/);
  });
});

describe('contrast of controls and the high-priority badge', () => {
  it('controls are outlined with the 3:1 control border, never the faint card hairline', async () => {
    const css = await read();
    expect(css).toMatch(/--pr-control-border:\s*color-mix\(in srgb, var\(--color-text-primary\) 55%, var\(--color-surface\)\);/);
    for (const selector of ['.iconBtn', '.secondaryBtn', '.segmented', '.actionList']) expect(rule(css, selector)).toMatch(/var\(--pr-control-border\)/);
    expect(css).toMatch(/\.shell input, \.shell select, \.shell textarea \{ border-color: var\(--pr-control-border\); \}/);
    for (const selector of ['button.chipBtn', '.dangerBtn']) expect(rule(css, selector)).toMatch(/border: 1px solid var\(--color-danger\)/);
    for (const selector of ['.iconBtn', 'button.chipBtn', '.dangerBtn', '.secondaryBtn']) expect(rule(css, selector)).not.toMatch(/var\(--color-border\)/);
  });

  it('high priority is the warning colour on the warning tint (a designed pair), not primary text on it', async () => {
    const high = rule(await read(), '.priorityHigh');
    expect(high).toMatch(/background: var\(--color-warning-bg\)/);
    expect(high).toMatch(/\bcolor: var\(--color-warning\)/);
    expect(high).not.toMatch(/color: var\(--color-text-primary\)/);
  });

  it('nothing sits in tertiary grey on a sunken surface (4.2:1 in one theme)', async () => {
    const css = await read();
    for (const selector of ['.chip', '.chipStatus', '.assignPanel', '.priorityBadge']) expect(rule(css, selector)).not.toMatch(/--color-text-tertiary/);
  });
});

describe('the Members page rows', () => {
  it('members and invitations are hairline rows: one border round the list, one hairline between rows, no per-row boxes', async () => {
    const css = await read();
    expect(rule(css, '.rowList')).toMatch(/border: 1px solid var\(--color-border\)/);
    expect(css).toMatch(/\.memberRow \+ \.memberRow, \.inviteRow \+ \.inviteRow \{ border-top: 1px solid var\(--color-border\); \}/);
    expect(rule(css, '.memberRow, .inviteRow')).not.toMatch(/border:/);
  });

  it('the list does not clip, so the "..." menu can open over the next row', async () => {
    expect(rule(await read(), '.rowList')).not.toMatch(/overflow/);
  });

  it('buttons are outlined with the control border (danger ones with the danger colour); role tags are text-secondary on the surface, never tertiary', async () => {
    const css = await read();
    expect(rule(css, '.smallBtn')).toMatch(/var\(--pr-control-border\)/);
    expect(rule(css, '.smallDanger')).toMatch(/var\(--color-danger\)/);
    expect(rule(css, '.confirmDanger')).toMatch(/border-color: var\(--color-danger\)/);
    for (const selector of ['.roleTag', '.memberMeta']) expect(rule(css, selector)).not.toMatch(/--color-text-tertiary/);
    expect(rule(css, '.roleTag')).toMatch(/color: var\(--color-text-secondary\)/);
  });
});

describe('the Activity page', () => {
  it('older-activity row: one hairline, an outlined control, muted empty state (never tertiary on the card)', async () => {
    const css = await read();
    expect(rule(css, '.feedMore')).toMatch(/border-top: 1px solid var\(--color-border\)/);
    expect(css).toMatch(/\.feedMore button \{[^}]*var\(--pr-control-border\)/);
    expect(rule(css, '.feedEmpty')).toMatch(/--color-text-secondary/);
    expect(rule(css, '.activityCard')).toMatch(/border: 1px solid var\(--color-border\)/);
  });
});

describe('the My Work page', () => {
  it('task cards are bordered links with the shared radius, a visible focus ring and no tertiary text; overdue uses the danger colour', async () => {
    const css = await read();
    expect(rule(css, '.workCard')).toMatch(/border: 1px solid var\(--color-border\)/);
    expect(rule(css, '.workCard')).toMatch(/border-radius: var\(--pr-radius\)/);
    expect(rule(css, '.workCard:focus-visible')).toMatch(/outline: 2px solid/);
    expect(rule(css, '.workOverdue')).toMatch(/--color-danger/);
    for (const selector of ['.workMeta', '.workIntro']) expect(rule(css, selector)).not.toMatch(/--color-text-tertiary/);
  });
});

describe('the loading state', () => {
  it('fades in after a delay (no flash on fast answers), spins with a round border only, and stands still for reduced motion', async () => {
    const css = await read();
    expect(rule(css, '.loading')).toMatch(/opacity: 0/);
    expect(rule(css, '.loading')).toMatch(/animation: prLoadingIn [^;]*0\.2s forwards/);
    expect(rule(css, '.spinner')).toMatch(/border-radius: 50%/);
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{ \.spinner \{ animation: none; \} \}/);
  });
});
