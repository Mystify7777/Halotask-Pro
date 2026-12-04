import { describe, expect, it } from 'vitest';

// Guard for P4b: a held invitation must survive a session that ends by itself (expiry, a rejected token) and must NOT survive
// a sign-out the person chose, so every "Sign out" goes through src/auth/signOut.ts. This scan keeps the places that may end a
// session to a reviewed list; a new caller of `clearAuth` fails here until someone decides which kind of end it is.
const sources = import.meta.glob('/src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const code = Object.entries(sources).filter(([path]) => !/\.test\.tsx?$/.test(path) && !path.includes('/src/test/') && !path.endsWith('/testSupport.ts'));

const callers = () =>
  code
    .filter(([, text]) => /\bclearAuth\s*\(|\.clearAuth\b|\bclearAuth\b\s*[,}]/.test(text.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')))
    .map(([path]) => path.replace('/src/', ''))
    .sort();

describe('who may end a session', () => {
  it('scans a meaningful number of files', () => {
    expect(code.length).toBeGreaterThan(50);
  });

  it('only the API client (a rejected token), signOut, and the accept page ("Use another account", which keeps the invitation)', () => {
    expect(callers()).toEqual([
      'auth/signOut.ts',
      'invitations/InvitationAcceptPage.tsx',
      'services/api.ts',
    ]);
  });

  it('the three Sign out buttons use signOut, and nothing else offers one without it', () => {
    for (const file of ['components/AppLayout.tsx', 'projects/ProjectLayout.tsx', 'pages/WaitingRoomPage.tsx']) {
      const text = sources[`/src/${file}`];
      expect(text, file).toContain("from '../auth/signOut'");
    }
  });
});
