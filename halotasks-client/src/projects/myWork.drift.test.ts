import { describe, expect, it } from 'vitest';
import { WORK_RESULT_CAP } from './myWorkReads';
import { ME_WORK_URL } from './projectUrls';

// The constants also exist in the server SOURCE. The contract file pins them (and the server tests prove the real app matches the
// file); this reads the source as text so that a server change that skips the contract file fails here too. A drift guard, not a contract.
const utils = import.meta.glob('../../../halotasks-server/src/utils/myWork.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const routes = import.meta.glob('../../../halotasks-server/src/routes/me.routes.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const app = import.meta.glob('../../../halotasks-server/src/app.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const utilsSource = Object.values(utils)[0];
const routesSource = Object.values(routes)[0];
const appSource = Object.values(app)[0];

describe('My Work against the server source', () => {
  it('the server source is readable from here', () => {
    expect(utilsSource).toBeTruthy();
    expect(routesSource).toBeTruthy();
    expect(appSource).toBeTruthy();
  });
  it('the result cap is the server constant', () => {
    expect(utilsSource).toContain(`export const MY_WORK_RESULT_CAP = ${WORK_RESULT_CAP};`);
  });
  it('the url is the server route: /api/me mounted, GET /work', () => {
    expect(ME_WORK_URL).toBe('/api/me/work');
    expect(appSource).toContain("app.use('/api/me',");
    expect(routesSource).toContain("meRouter.get('/work',");
  });
});
