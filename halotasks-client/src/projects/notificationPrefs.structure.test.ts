import { describe, expect, it } from 'vitest';

// P8c source guards: who may reach the notification preference, and what the settings component may never do.
const sources = import.meta.glob(['../**/*.ts', '../**/*.tsx', '!../**/*.test.ts', '!../**/*.test.tsx'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
// Comments are removed first: a guard must read code, and the comments here say what the code must never do.
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const files = Object.entries(sources).map(([file, text]) => [file.replace(/\\/g, '/').replace(/^\.\//, '../projects/'), withoutComments(text)] as const);

describe('who reaches /api/me/notifications', () => {
  it('only the projects folder and the one settings component', () => {
    const touching = files
      .filter(([, text]) => /notificationPrefsService|ME_NOTIFICATIONS_URL|\/api\/me\/notifications|notificationPrefs'/.test(text))
      .map(([file]) => file)
      .sort();
    expect(touching).toEqual(['../components/settings/ProjectNotificationSettings.tsx', '../projects/notificationPrefs.ts', '../projects/projectUrls.ts']);
  });

  it('the settings page only mounts the component', () => {
    const page = files.find(([file]) => file === '../pages/SettingsPage.tsx')![1];
    expect(page).toContain('ProjectNotificationSettings');
    expect(page).not.toMatch(/notificationPrefs|ME_NOTIFICATIONS_URL|\/api\/me\/notifications/);
  });
});

describe('the settings component', () => {
  const component = files.find(([file]) => file === '../components/settings/ProjectNotificationSettings.tsx')![1];

  it('never asks for permission, subscribes or reaches the push code', () => {
    expect(component).not.toMatch(/requestPermission|\.subscribe\(|\.pushManager|getSubscription|serviceWorker\.(ready|register)|usePushSubscription|subscribePush|unsubscribePush/);
  });

  it('has no email control (email is P8d)', () => {
    expect(component).not.toMatch(/email/i);
  });
});
