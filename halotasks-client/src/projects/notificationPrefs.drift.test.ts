import { describe, expect, it } from 'vitest';
import { ME_NOTIFICATIONS_URL } from './projectUrls';

// The constants also exist in the server SOURCE. The contract file pins them (and the server tests prove the real app matches the
// file); this reads the source as text so that a server change that skips the contract file fails here too. A drift guard, not a contract.
const routes = import.meta.glob('../../../halotasks-server/src/routes/me.routes.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const app = import.meta.glob('../../../halotasks-server/src/app.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const validators = import.meta.glob('../../../halotasks-server/src/utils/projectNotificationValidators.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const payload = import.meta.glob('../../../halotasks-server/src/services/projectNotifications.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const routesSource = Object.values(routes)[0];
const appSource = Object.values(app)[0];
const validatorSource = Object.values(validators)[0];
const payloadSource = Object.values(payload)[0];

describe('the notification preference against the server source', () => {
  it('the server source is readable from here', () => {
    for (const source of [routesSource, appSource, validatorSource, payloadSource]) expect(source).toBeTruthy();
  });
  it('the url is the server route: /api/me mounted, GET and PUT /notifications', () => {
    expect(ME_NOTIFICATIONS_URL).toBe('/api/me/notifications');
    expect(appSource).toContain("app.use('/api/me',");
    expect(routesSource).toContain("meRouter.get('/notifications',");
    expect(routesSource).toContain("meRouter.put('/notifications',");
  });
  it('the body is exactly { push }, with no email control', () => {
    expect(validatorSource).toContain("keys[0] !== 'push'");
    expect(validatorSource).toContain('keys.length !== 1');
  });
  it('the push the server sends carries the destination this client opens: /projects/<projectId>/tasks, renotify with a per-task tag', () => {
    expect(payloadSource).toContain('tag: `halotask-assigned-${taskId}`');
    expect(payloadSource).toContain('url: `/projects/${projectId}/tasks`');
    expect(payloadSource).toContain('renotify: true');
  });
});
