import { describe, expect, it } from 'vitest';

// Vitest replaces CSS imports (even ?raw) with an empty string, so the stylesheet is read from disk. The specifier is not a
// literal because the client project has no Node typings.
const nodeFs = 'node:fs';
const { readFileSync } = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (path: string, encoding: 'utf8') => string };
// Vitest runs from the client project root, so the path is relative to it (forward slashes work on Windows too).
const tokensCss = readFileSync('src/styles/tokens.css', 'utf8').replace(/\r\n/g, '\n');

// Issues #82 and #83 — the monochrome themes are seeds plus ONE shared mapping. These tests keep it complete (every colour token
// the coloured themes define is defined for both monochrome themes), free of copied values, and readable.

const block = (selector: string): string => {
  const start = tokensCss.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block`);
  return tokensCss.slice(start, tokensCss.indexOf('\n}\n', start));
};
const declared = (css: string, prefix: string) => [...css.matchAll(new RegExp(`(${prefix}[a-z0-9-]+):\\s*([^;]+);`, 'g'))].map((m) => [m[1], m[2].trim()] as const);

const sunrise = block("[data-theme='sunrise']");
const mapping = block(":root,\n[data-theme='light-mono'],\n[data-theme='dark-mono']");
const light = block(":root,\n[data-theme='light-mono']");
const dark = block("[data-theme='dark-mono']");

describe('monochrome tokens', () => {
  it('map every colour token the coloured themes define, exactly once', () => {
    const wanted = declared(sunrise, '--color-').map(([name]) => name);
    const mapped = declared(mapping, '--color-').map(([name]) => name);
    expect(wanted.length).toBeGreaterThan(80);
    expect(mapped.sort()).toEqual([...wanted].sort());
  });

  it('the shared mapping contains no copied colours: every value is built from the --mono- seeds', () => {
    for (const [name, value] of declared(mapping, '--color-')) {
      expect(value, name).toMatch(/var\(--mono-/);
      expect(value, name).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    }
  });

  it('both themes define the same seeds, so neither can be missing one', () => {
    const names = (css: string) => declared(css, '--mono-').map(([name]) => name).sort();
    expect(names(light)).toEqual(names(dark));
    expect(names(light).length).toBeGreaterThanOrEqual(30);
  });

  it('declare the right colour-scheme, and light is the fallback when no theme is set', () => {
    expect(light).toContain('color-scheme: light');
    expect(dark).toContain('color-scheme: dark');
    expect(light.startsWith(':root,')).toBe(true);
  });

  it('are not tinted: the surface and text seeds are pure greys', () => {
    for (const css of [light, dark]) {
      for (const [name, value] of declared(css, '--mono-')) {
        if (!/^--mono-(bg|surface|raised|sunken|border|border-strong|border-subtle|text|text-2|text-3|link|accent|accent-strong|on-accent|header|on-header|sky|sky-body)$/.test(name)) continue;
        const hex = value.replace('#', '');
        expect(hex, name).toMatch(/^[0-9A-Fa-f]{6}$/);
        expect(hex.slice(0, 2).toLowerCase(), name).toBe(hex.slice(2, 4).toLowerCase());
        expect(hex.slice(2, 4).toLowerCase(), name).toBe(hex.slice(4, 6).toLowerCase());
      }
    }
  });
});

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe.each([
  ['light-mono', light],
  ['dark-mono', dark],
])('%s readability (WCAG)', (_name, css) => {
  const seed = Object.fromEntries(declared(css, '--mono-'));

  it.each([
    ['text', 'bg'], ['text', 'surface'], ['text-2', 'surface'], ['text-2', 'raised'], ['text-3', 'surface'],
    ['text-3', 'bg'], ['text-3', 'raised'], ['text-3', 'sunken'], ['on-accent', 'accent'], ['on-header', 'header'], ['link', 'bg'],
  ])('text %s on %s is at least 4.5:1', (fg, bg) => {
    expect(contrast(seed[`--mono-${fg}`], seed[`--mono-${bg}`])).toBeGreaterThanOrEqual(4.5);
  });

  it('input borders are at least 3:1 against the surface', () => {
    expect(contrast(seed['--mono-border-strong'], seed['--mono-surface'])).toBeGreaterThanOrEqual(3);
  });
});
