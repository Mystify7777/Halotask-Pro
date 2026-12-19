import { describe, expect, it, vi } from 'vitest';
import swSource from '../public/sw.js?raw';

// P8c, Q5: the service worker (public/sw.js, plain script) is run here with a fake worker scope. Proven: what a push shows and where a
// click may go. Not proven: a real browser's service worker, a real push service, a real notification being clicked.

const ORIGIN = 'https://app.halotasks.test';

type Listener = (event: unknown) => void;

function boot() {
  const listeners = new Map<string, Listener>();
  const shown: Array<{ title: string; options: Record<string, unknown> }> = [];
  const opened: string[] = [];
  const focused: string[] = [];
  let windows: Array<{ url: string; focus: () => Promise<unknown> }> = [];
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    skipWaiting: () => {},
    registration: { showNotification: vi.fn(async (title: string, options: Record<string, unknown>) => void shown.push({ title, options })) },
    clients: {
      claim: () => {},
      matchAll: async () => windows,
      openWindow: async (url: string) => void opened.push(url),
    },
  };
  new Function('self', 'caches', 'fetch', 'URL', swSource)(self, {}, vi.fn(), URL);

  const push = async (payload: unknown) => {
    let work: Promise<unknown> = Promise.resolve();
    listeners.get('push')!({
      data: { json: () => payload, text: () => String(payload) },
      waitUntil: (p: Promise<unknown>) => void (work = p),
    });
    await work;
    return shown[shown.length - 1];
  };
  const pushText = async (text: string) => {
    let work: Promise<unknown> = Promise.resolve();
    listeners.get('push')!({
      data: { json: () => JSON.parse(text), text: () => text },
      waitUntil: (p: Promise<unknown>) => void (work = p),
    });
    await work;
    return shown[shown.length - 1];
  };
  const click = async (data: unknown) => {
    let work: Promise<unknown> = Promise.resolve();
    const closed = vi.fn();
    listeners.get('notificationclick')!({ notification: { close: closed, data }, waitUntil: (p: Promise<unknown>) => void (work = p) });
    await work;
    return closed;
  };
  return {
    push,
    pushText,
    click,
    shown,
    opened,
    focused,
    setWindows: (urls: string[]) => {
      windows = urls.map((url) => ({ url, focus: async () => void focused.push(url) }));
    },
  };
}

const targetFor = async (url: unknown) => {
  const sw = boot();
  const shown = await sw.push({ title: 'T', body: 'B', tag: 'x', url });
  return (shown.options.data as { url: string }).url;
};

describe('where a notification click may go', () => {
  it.each([
    ['a valid path', '/projects/abc/tasks', '/projects/abc/tasks'],
    ['a valid path with a query and a fragment', '/projects/abc/tasks?x=1#top', '/projects/abc/tasks?x=1#top'],
    ['a valid same-origin absolute URL, reduced to its path', `${ORIGIN}/projects/abc/tasks`, '/projects/abc/tasks'],
  ])('%s is accepted', async (_name, candidate, expected) => {
    expect(await targetFor(candidate)).toBe(expected);
  });

  it.each([
    ['a backslash host', '/\\evil.example'],
    ['a protocol-relative address', '//evil.example'],
    ['another origin', 'https://evil.example/projects/abc/tasks'],
    ['a look-alike origin', `${ORIGIN}.evil.example/projects`],
    ['credentials before the host', `https://app.halotasks.test@evil.example/`],
    ['a javascript scheme', 'javascript:alert(1)'],
    ['a data scheme', 'data:text/html,<b>x</b>'],
    ['a malformed string', 'http://'],
    ['an empty string', ''],
    ['a number', 42],
    ['an object', { url: '/x' }],
    ['null', null],
    ['a tab inside the slashes', '/\t/evil.example'],
    ['a dot segment that leaves two leading slashes', '/.//evil.example'],
  ])('%s falls back to the root', async (_name, candidate) => {
    expect(await targetFor(candidate)).toBe('/');
  });

  it('an encoded slash pair stays plain text in a same-origin path: it is not read as a host', async () => {
    expect(await targetFor('/%2F%2Fevil.example')).toBe('/%2F%2Fevil.example');
  });

  it('a payload with no url (every personal reminder) keeps showing exactly what it showed before', async () => {
    const sw = boot();
    const shown = await sw.push({ title: 'Reminder', body: 'Task due', tag: 'halotask-task-1' });
    expect(shown.title).toBe('Reminder');
    expect(shown.options).toEqual({
      body: 'Task due',
      tag: 'halotask-task-1',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      renotify: true,
      data: { url: '/' },
    });
  });

  it('a text payload that is not JSON still shows, and goes to the root', async () => {
    const sw = boot();
    const shown = await sw.pushText('plain words');
    expect(shown.title).toBe('HaloTasks');
    expect(shown.options.body).toBe('plain words');
    expect((shown.options.data as { url: string }).url).toBe('/');
  });
});

describe('the click itself', () => {
  it('opens the validated destination in a new window when no window shows it, and closes the notification', async () => {
    const sw = boot();
    sw.setWindows([`${ORIGIN}/dashboard`]);
    const closed = await sw.click({ url: '/projects/abc/tasks' });
    expect(closed).toHaveBeenCalledOnce();
    expect(sw.opened).toEqual(['/projects/abc/tasks']);
    expect(sw.focused).toEqual([]);
  });

  it('focuses a window that already shows the destination', async () => {
    const sw = boot();
    sw.setWindows([`${ORIGIN}/dashboard`, `${ORIGIN}/projects/abc/tasks`]);
    await sw.click({ url: '/projects/abc/tasks' });
    expect(sw.focused).toEqual([`${ORIGIN}/projects/abc/tasks`]);
    expect(sw.opened).toEqual([]);
  });

  it.each([
    ['a query that merely contains the target', '/dashboard?next=/projects/abc/tasks'],
    ['a longer route that starts with the target', '/projects/abc/tasks-archive'],
    ['a sub-route of the target', '/projects/abc/tasks/archive'],
    ['a route that ends with the target', '/old/projects/abc/tasks'],
    ['a fragment that contains the target', '/dashboard#/projects/abc/tasks'],
    ['the target as a path on another origin', 'https://evil.example/projects/abc/tasks'],
    ['the target path on a look-alike origin', 'https://app.halotasks.test.evil.example/projects/abc/tasks'],
    ['a window url that cannot be parsed', 'not a url'],
  ])('a window showing %s is NOT the destination: a new window is opened', async (_name, shownUrl) => {
    const sw = boot();
    sw.setWindows([shownUrl.startsWith('/') ? `${ORIGIN}${shownUrl}` : shownUrl]);
    await sw.click({ url: '/projects/abc/tasks' });
    expect(sw.focused).toEqual([]);
    expect(sw.opened).toEqual(['/projects/abc/tasks']);
  });

  it.each([
    ['the same route with one trailing slash', '/projects/abc/tasks/'],
    ['the same route with a query the destination does not have', '/projects/abc/tasks?filter=mine'],
    ['the same route with a fragment the destination does not have', '/projects/abc/tasks#top'],
  ])('%s IS the destination: the window is focused', async (_name, shownUrl) => {
    const sw = boot();
    sw.setWindows([`${ORIGIN}${shownUrl}`]);
    await sw.click({ url: '/projects/abc/tasks' });
    expect(sw.focused).toEqual([`${ORIGIN}${shownUrl}`]);
    expect(sw.opened).toEqual([]);
  });

  it('a destination with a query or fragment needs the window to show the same one', async () => {
    const sw = boot();
    sw.setWindows([`${ORIGIN}/projects/abc/tasks?x=2`, `${ORIGIN}/projects/abc/tasks#other`]);
    await sw.click({ url: '/projects/abc/tasks?x=1' });
    expect(sw.opened).toEqual(['/projects/abc/tasks?x=1']);
    const sw2 = boot();
    sw2.setWindows([`${ORIGIN}/projects/abc/tasks#other`, `${ORIGIN}/projects/abc/tasks#me`]);
    await sw2.click({ url: '/projects/abc/tasks#me' });
    expect(sw2.focused).toEqual([`${ORIGIN}/projects/abc/tasks#me`]);
  });

  it('the first window that really shows it is focused, not an earlier misleading one', async () => {
    const sw = boot();
    sw.setWindows([`${ORIGIN}/dashboard?next=/projects/abc/tasks`, `${ORIGIN}/projects/abc/tasks`]);
    await sw.click({ url: '/projects/abc/tasks' });
    expect(sw.focused).toEqual([`${ORIGIN}/projects/abc/tasks`]);
  });

  it('a click on a personal reminder behaves as before: root, focus any open window', async () => {
    const sw = boot();
    sw.setWindows([`${ORIGIN}/dashboard`]);
    await sw.click({ url: '/' });
    expect(sw.focused).toEqual([`${ORIGIN}/dashboard`]);
    const alone = boot();
    await alone.click({ url: '/' });
    expect(alone.opened).toEqual(['/']);
  });

  it('a personal reminder does not take a window of another origin for the app', async () => {
    const sw = boot();
    sw.setWindows(['https://evil.example/']);
    await sw.click({ url: '/' });
    expect(sw.focused).toEqual([]);
    expect(sw.opened).toEqual(['/']);
  });

  it('a notification with no stored data goes to the root', async () => {
    const sw = boot();
    await sw.click(undefined);
    expect(sw.opened).toEqual(['/']);
  });
});
