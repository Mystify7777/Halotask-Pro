import { describe, expect, it } from 'vitest';

// Issue #53 — one shared content width for Settings, Reminders and Insights, and a readable max width for the four auth cards.
// Vitest blanks CSS imports, so the stylesheets are read from disk (see tokens.monochrome.test.ts for why the specifier is not a literal).
const nodeFs = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (path: string, encoding: 'utf8') => string };
const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');

const tokens = read('src/styles/tokens.css');
const appCss = read('src/styles/app.css');
const authCss = read('src/pages/AuthPages.module.css');
const insightsPage = read('src/pages/InsightsPage.tsx');
const settingsPage = read('src/pages/SettingsPage.tsx');
const remindersPage = read('src/pages/RemindersPage.tsx');

const rule = (css: string, selector: string, from = 0): string => {
  const start = css.indexOf(`${selector} {`, from);
  if (start < 0) throw new Error(`no ${selector} rule`);
  return css.slice(start, css.indexOf('}', start));
};

describe('shared content width (Insights, Reminders, Settings)', () => {
  it('defines one token: 60vw up to 960px, but never below 640px or the full width of a smaller screen', () => {
    expect(tokens).toMatch(/--content-width:\s*max\(min\(60vw, 960px\), min\(100%, 640px\)\);/);
  });

  it('applies the token to .settings-page, centred, with no fixed pixel width of its own', () => {
    const settings = rule(appCss, '.settings-page');
    expect(settings).toContain('max-width: var(--content-width)');
    expect(settings).toContain('margin-inline: auto');
    expect(settings).toContain('width: 100%');
    expect(settings).not.toMatch(/max-width:\s*\d/);
  });

  it('all three pages use .settings-page, and Insights no longer has its own narrower column', () => {
    for (const page of [settingsPage, remindersPage, insightsPage]) expect(page).toContain('className="settings-page"');
    expect(insightsPage).not.toContain('insights-page');
    expect(appCss).not.toContain('insights-max-width');
    expect(appCss).not.toContain('.insights-page');
  });
});

describe('auth card width (Login, Register, Forgot password, Reset password)', () => {
  it('has a shared max width token', () => {
    expect(tokens).toMatch(/--auth-card-max-width:\s*560px;/);
  });

  it('caps and centres the card, keeping today\'s side margins on phones', () => {
    const card = rule(authCss, '.card');
    expect(card).toContain('max-width: var(--auth-card-max-width)');
    expect(card).toContain('align-self: center');
    expect(card).toContain('width: calc(100% - 2 * var(--space-5))');
  });

  it('keeps the edge-to-edge card at 360px and below', () => {
    const small = rule(authCss, '.card', authCss.indexOf('@media (max-width: 360px)'));
    expect(small).toContain('width: 100%');
    expect(small).toContain('max-width: none');
  });

  it('all four auth pages share the one stylesheet', () => {
    for (const name of ['LoginPage', 'RegisterPage', 'ForgotPasswordPage', 'ResetPasswordPage'])
      expect(read(`src/pages/${name}.tsx`)).toContain("from './AuthPages.module.css'");
  });
});
