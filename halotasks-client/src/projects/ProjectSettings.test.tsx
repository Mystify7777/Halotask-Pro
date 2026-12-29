import 'fake-indexeddb/auto';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { Link, MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The owner's settings (rename/description, archive, unarchive) through the real page, hook, write infrastructure, cache and auth
// store (fake-indexeddb); only the HTTP service is replaced. The wire shapes are proven in projectAdmin.contract.test.ts and, against
// the real server app, in halotasks-server/tests. Not proven: a real server, a real browser (see the browser run), real MongoDB.
const svc = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), getAnswer: vi.fn(), members: vi.fn(), update: vi.fn(), archive: vi.fn(), unarchive: vi.fn(), create: vi.fn() }));
vi.mock('./projectService', () => ({ projectService: svc }));

import ProjectDetailPage from './ProjectDetailPage';
import { clearProjectCache, projectKeys, readProjectCache, writeProjectCache } from './projectCache';
import { useFeatureStore } from './projectsFeature';
import { useAuthStore } from '../store/authStore';
import { offlineDb } from '../offline/db';
import { httpError, makeMember, makeProject, networkError, PID, projectNotFoundError, resetAuth, routeMissingError, setOnline, settle, signIn } from './testSupport';

const owner = (over: Record<string, unknown> = {}) => makeProject({ role: 'owner', ...over });
const answer = (over: Record<string, unknown> = {}) => ({ status: 200, data: { project: owner(over) } });
const SESSION_A = { userId: 'a', token: 't-a' };
const archivedOver = { status: 'archived', archivedAt: '2026-11-03T00:00:00.000Z' };
const withBody = (status: number, data: unknown) => Object.assign(httpError(status), { response: { status, data, statusText: '', headers: {}, config: {} } });
const FORBIDDEN = withBody(403, { code: 'FORBIDDEN', message: 'You do not have permission to do that in this project' });
const ARCHIVED = withBody(409, { code: 'PROJECT_ARCHIVED', message: 'This project is archived and read only' });

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={[`/projects/${PID}`]}>
      <Routes><Route path="/projects/:projectId" element={<ProjectDetailPage />} /></Routes>
    </MemoryRouter>,
  );
const nameBox = () => screen.getByLabelText('Name') as HTMLInputElement;
const descriptionBox = () => screen.getByLabelText('Description (optional)') as HTMLTextAreaElement;
const saveButton = () => screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement;
const click = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); await settle(); };
const type = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } });
const openOwnerPage = async (over: Record<string, unknown> = {}) => {
  svc.get.mockResolvedValue(owner(over));
  renderPage();
  await screen.findByRole('heading', { name: 'Settings' });
  // The details are behind an "Edit details" button (closed on the page); most tests are about the fields, so open them here.
  fireEvent.click(screen.getByRole('button', { name: 'Edit details' }));
};
const storageKeys = async () => {
  const keys: string[] = [];
  await offlineDb.removeWhere((key) => { keys.push(key); return false; });
  return keys.sort();
};

beforeEach(async () => {
  for (const fn of Object.values(svc)) fn.mockReset();
  // By default the whole-response re-read answers what `get` would, wrapped in the pinned envelope (tests override it for envelope cases).
  svc.getAnswer.mockImplementation(async (...args: unknown[]) => ({ status: 200, data: { project: await svc.get(...args) } }));
  svc.list.mockResolvedValue([]);
  svc.members.mockResolvedValue([makeMember()]);
  setOnline(true);
  resetAuth();
  useFeatureStore.setState({ generation: null, status: 'unknown' });
  signIn('a');
  await clearProjectCache();
  await settle();
});

describe('who is offered the settings (only on the server\'s own answer, never a saved copy)', () => {
  it('an owner on a fresh answer sees the settings; Save is off until something changes', async () => {
    await openOwnerPage();
    expect(nameBox().value).toBe('Apollo');
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Archive project…' })).toBeTruthy();
  });

  it('a member sees none', async () => {
    svc.get.mockResolvedValue(makeProject({ role: 'member' }));
    renderPage();
    await screen.findByText('Apollo');
    expect(screen.queryByRole('heading', { name: 'Settings' })).toBeNull();
    expect(screen.queryByLabelText('Name')).toBeNull();
  });

  it('a saved copy that says "owner" enables nothing: the server answers "member", the saved copy is never used for controls', async () => {
    await writeProjectCache('a', projectKeys.detail('a', PID), owner());
    svc.get.mockResolvedValue(makeProject({ role: 'member' }));
    renderPage();
    await screen.findByText('Apollo');
    expect(screen.queryByLabelText('Name')).toBeNull();
  });

  it.each([
    ['the server cannot be reached', () => svc.get.mockRejectedValue(networkError()), () => undefined],
    ['the browser is offline', () => svc.get.mockResolvedValue(owner()), () => setOnline(false)],
  ])('when %s, a saved copy shows no controls, only a line saying changes are not available', async (_label, arrange, before) => {
    await writeProjectCache('a', projectKeys.detail('a', PID), owner());
    arrange();
    before();
    renderPage();
    expect(await screen.findByText(/Changes aren't available while this is a saved copy/)).toBeTruthy();
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(screen.queryByRole('button', { name: /Archive|Save/ })).toBeNull();
    expect(svc.update).not.toHaveBeenCalled();
  });

  it('an archived project: the owner sees only Unarchive and the fields locked, with the reason', async () => {
    await openOwnerPage(archivedOver);
    expect(nameBox().disabled).toBe(true);
    expect(descriptionBox().disabled).toBe(true);
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByText('Unarchive this project to rename it.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Unarchive project' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Archive project/ })).toBeNull();
  });
});

describe('rename and description', () => {
  it('sends only what changed, bound to the signed-in session; shows and saves the SERVER\'s answer (detail and list entry)', async () => {
    await writeProjectCache('a', projectKeys.list('a'), [owner()]);
    await openOwnerPage();
    svc.update.mockResolvedValue(answer({ name: 'Gemini', updatedAt: '2026-11-09T00:00:00.000Z' }));
    type(nameBox(), '  Gemini  ');
    await click('Save changes');
    expect(svc.update).toHaveBeenCalledTimes(1);
    expect(svc.update).toHaveBeenCalledWith(PID, { name: 'Gemini' }, SESSION_A);
    expect(await screen.findByRole('heading', { name: 'Gemini' })).toBeTruthy();
    expect(screen.getByText('Saved.')).toBeTruthy();
    expect(svc.get).toHaveBeenCalledTimes(1); // the server's answer is adopted, not asked for again
    expect(((await readProjectCache('a', projectKeys.detail('a', PID))) as { data: { name: string } }).data.name).toBe('Gemini');
    expect(((await readProjectCache('a', projectKeys.list('a'))) as { data: Array<{ name: string }> }).data[0].name).toBe('Gemini');
    expect(saveButton().disabled).toBe(true);
  });

  it('a description alone; clearing it sends null', async () => {
    await openOwnerPage();
    svc.update.mockResolvedValueOnce(answer({ description: 'New words' })).mockResolvedValueOnce(answer({ description: null }));
    type(descriptionBox(), ' New words ');
    await click('Save changes');
    expect(svc.update).toHaveBeenLastCalledWith(PID, { description: 'New words' }, SESSION_A);
    type(descriptionBox(), '   ');
    await click('Save changes');
    expect(svc.update).toHaveBeenLastCalledWith(PID, { description: null }, SESSION_A);
  });

  it('an empty or over-long entry is refused locally, with no request', async () => {
    await openOwnerPage();
    type(nameBox(), '   ');
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByText('Give the project a name.')).toBeTruthy();
    type(nameBox(), 'a'.repeat(81));
    expect(saveButton().disabled).toBe(true);
    type(nameBox(), 'ok');
    type(descriptionBox(), 'd'.repeat(1001));
    expect(saveButton().disabled).toBe(true);
    fireEvent.submit(saveButton().closest('form')!);
    expect(svc.update).not.toHaveBeenCalled();
  });

  it('a double submit sends one request', async () => {
    await openOwnerPage();
    let release!: (value: unknown) => void;
    svc.update.mockReturnValue(new Promise((resolve) => (release = resolve)));
    type(nameBox(), 'Gemini');
    const form = saveButton().closest('form')!;
    await act(async () => { fireEvent.submit(form); fireEvent.submit(form); });
    expect(svc.update).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Saving…')).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    await act(async () => release(answer({ name: 'Gemini' })));
    await settle();
    expect(screen.getByText('Saved.')).toBeTruthy();
  });

  it('a pinned 400 shows the server\'s reason, keeps what was typed and changes nothing saved', async () => {
    await openOwnerPage();
    const before = await storageKeys();
    svc.update.mockRejectedValue(withBody(400, { message: 'name must be 1 to 80 characters' }));
    type(nameBox(), 'Gemini');
    await click('Save changes');
    expect(screen.getByText('name must be 1 to 80 characters')).toBeTruthy();
    expect(nameBox().value).toBe('Gemini');
    expect(svc.get).toHaveBeenCalledTimes(1);
    expect(saveButton().disabled).toBe(false); // a pinned refusal proves nothing changed: another try is allowed
    expect(await storageKeys()).toEqual(before);
  });
});

describe('while the page re-reads', () => {
  it('the settings stay on screen with what was typed, but nothing can be sent until the server has answered again', async () => {
    await openOwnerPage();
    svc.update.mockRejectedValue(FORBIDDEN);
    svc.get.mockReturnValue(new Promise(() => undefined)); // the re-read that a refusal asks for never answers
    type(nameBox(), 'Gemini');
    await click('Save changes');
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy();
    expect(nameBox().value).toBe('Gemini');
    expect(nameBox().disabled).toBe(true);
    expect(saveButton().disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Archive project…' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(saveButton().closest('form')!);
    expect(svc.update).toHaveBeenCalledTimes(1);
  });
});

describe('archive and unarchive', () => {
  it('archiving asks first; Cancel sends nothing; confirming archives and the page, detail and list follow the server\'s answer', async () => {
    await writeProjectCache('a', projectKeys.list('a'), [owner()]);
    await openOwnerPage();
    await click('Archive project…');
    expect(screen.getByText(/It becomes read only for everyone/)).toBeTruthy();
    await click('Cancel');
    expect(svc.archive).not.toHaveBeenCalled();
    await click('Archive project…');
    svc.archive.mockResolvedValue(answer(archivedOver));
    await click('Archive project');
    expect(svc.archive).toHaveBeenCalledTimes(1);
    expect(svc.archive).toHaveBeenCalledWith(PID, SESSION_A);
    expect(screen.getByText('Project archived.')).toBeTruthy();
    expect(screen.getByText('archived')).toBeTruthy();
    expect(nameBox().disabled).toBe(true);
    expect(((await readProjectCache('a', projectKeys.list('a'))) as { data: Array<{ status: string }> }).data[0].status).toBe('archived');
    expect(((await readProjectCache('a', projectKeys.detail('a', PID))) as { data: { status: string } }).data.status).toBe('archived');
  });

  it('unarchiving needs no confirmation and brings the project back as the server answered', async () => {
    await openOwnerPage(archivedOver);
    svc.unarchive.mockResolvedValue(answer());
    await click('Unarchive project');
    expect(svc.unarchive).toHaveBeenCalledWith(PID, SESSION_A);
    expect(screen.getByText('Project is active again.')).toBeTruthy();
    expect(nameBox().disabled).toBe(false);
    expect(screen.getByRole('button', { name: 'Archive project…' })).toBeTruthy();
  });
});

describe('pinned refusals: nothing changed, and the page asks the server what is now true', () => {
  it('403: the person is told, and the project is re-read (the role may have just changed)', async () => {
    await openOwnerPage();
    svc.update.mockRejectedValue(FORBIDDEN);
    svc.get.mockResolvedValue(makeProject({ role: 'member' }));
    type(nameBox(), 'Gemini');
    await click('Save changes');
    expect(svc.get).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('heading', { name: 'Settings' })).toBeNull(); // the fresh answer says member: no controls any more
  });

  it('409 archived: re-read, and the controls switch to the archived layout', async () => {
    await openOwnerPage();
    svc.update.mockRejectedValue(ARCHIVED);
    svc.get.mockResolvedValue(owner(archivedOver));
    type(nameBox(), 'Gemini');
    await click('Save changes');
    expect(svc.get).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Unarchive project' })).toBeTruthy();
  });

  it('the exact "Project not found": the person is told, the project is re-read, and only the server\'s own 404 removes the saved copies and the list entry', async () => {
    await writeProjectCache('a', projectKeys.list('a'), [owner(), makeProject({ id: 'b'.repeat(24), name: 'Other' })]);
    await openOwnerPage();
    svc.archive.mockRejectedValue(projectNotFoundError());
    svc.get.mockRejectedValue(projectNotFoundError());
    await click('Archive project…');
    await click('Archive project');
    expect(svc.get).toHaveBeenCalledTimes(2);
    expect(await screen.findByText(/doesn't exist, or you're not a member/)).toBeTruthy();
    expect(await readProjectCache('a', projectKeys.detail('a', PID))).toBeNull();
    expect(((await readProjectCache('a', projectKeys.list('a'))) as { data: Array<{ name: string }> }).data.map((p) => p.name)).toEqual(['Other']);
  });

  it('an exact route-missing answer: projects are off', async () => {
    await openOwnerPage();
    svc.update.mockRejectedValue(routeMissingError(`/api/projects/${PID}`));
    svc.get.mockRejectedValue(routeMissingError(`/api/projects/${PID}`));
    type(nameBox(), 'Gemini');
    await click('Save changes');
    expect(await screen.findByText(/Projects aren't available/)).toBeTruthy();
  });
});

describe('an unknown answer is never a refusal and never destructive: the same session re-reads', () => {
  const saved = async () => {
    await writeProjectCache('a', projectKeys.list('a'), [owner()]);
    await writeProjectCache('a', projectKeys.members('a', PID), [makeMember()]);
  };
  const intact = async () => {
    expect(await readProjectCache('a', projectKeys.detail('a', PID))).not.toBeNull();
    expect(await readProjectCache('a', projectKeys.members('a', PID))).not.toBeNull();
    expect(((await readProjectCache('a', projectKeys.list('a'))) as { data: unknown[] }).data).toHaveLength(1);
  };

  it.each([
    ['a lost answer', networkError()],
    ['a 500', httpError(500)],
    ['a 404 of another message', httpError(404, 'Not found')],
    ['a 403 of another body', httpError(403, 'Forbidden')],
    ['a 429', httpError(429, 'Too many requests. Please try again later.')],
  ])('%s: re-read bound to the session; the effect is visible, so it is reported as done, with ONE write call and nothing removed', async (_label, error) => {
    await saved();
    await openOwnerPage();
    svc.update.mockRejectedValue(error);
    svc.get.mockResolvedValue(owner({ name: 'Gemini' }));
    type(nameBox(), 'Gemini');
    await click('Save changes');
    expect(svc.update).toHaveBeenCalledTimes(1);
    expect(svc.get).toHaveBeenLastCalledWith(PID, SESSION_A);
    expect(screen.getByText('Saved.')).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Gemini' })).toBeTruthy();
    await intact();
  });

  it('the re-read shows no effect: reported as not made, and trying again is offered (the change is idempotent)', async () => {
    await openOwnerPage();
    svc.update.mockRejectedValueOnce(networkError());
    svc.get.mockResolvedValue(owner());
    type(nameBox(), 'Gemini');
    await click('Save changes');
    expect(screen.getByText(/doesn't appear to have been made/)).toBeTruthy();
    expect(saveButton().disabled).toBe(false);
    expect(nameBox().value).toBe('Gemini');
    svc.update.mockResolvedValue(answer({ name: 'Gemini' }));
    await click('Save changes');
    expect(svc.update).toHaveBeenCalledTimes(2); // only the person's own second try
    expect(screen.getByText('Saved.')).toBeTruthy();
  });

  it('the re-read fails too: an explicit unresolved state, controls closed, Check again; never a second write', async () => {
    await openOwnerPage();
    svc.update.mockRejectedValue(networkError());
    svc.get.mockRejectedValue(networkError());
    type(nameBox(), 'Gemini');
    await click('Save changes');
    expect(screen.getByText(/couldn't confirm whether the change was made/)).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    expect(nameBox().disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Archive project…' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(saveButton().closest('form')!);
    expect(svc.update).toHaveBeenCalledTimes(1);

    svc.get.mockResolvedValue(owner({ name: 'Gemini' }));
    await click('Check again');
    expect(screen.getByText('Saved.')).toBeTruthy();
    expect(svc.update).toHaveBeenCalledTimes(1);
  });

  describe('the re-read is judged on the whole response, and on what the request asked for', () => {
    it('a rename whose re-read shows the requested name on a project archived in between: applied, not "not applied"', async () => {
      await openOwnerPage();
      svc.update.mockRejectedValue(networkError());
      svc.get.mockResolvedValue(owner({ name: 'Gemini', ...archivedOver }));
      type(nameBox(), 'Gemini');
      await click('Save changes');
      expect(screen.queryByText(/doesn't appear to have been made/)).toBeNull();
      expect(screen.getByText('Saved.')).toBeTruthy();
      expect(svc.update).toHaveBeenCalledTimes(1);
      expect(await screen.findByRole('heading', { name: 'Gemini' })).toBeTruthy();
      expect(screen.getByText('archived')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Unarchive project' })).toBeTruthy(); // the page shows what is now true
    });

    it('the same for a description-only change on a project archived in between', async () => {
      await openOwnerPage();
      svc.update.mockRejectedValue(networkError());
      svc.get.mockResolvedValue(owner({ description: 'New text', ...archivedOver }));
      type(descriptionBox(), 'New text');
      await click('Save changes');
      expect(screen.queryByText(/doesn't appear to have been made/)).toBeNull();
      expect(screen.getByText('Saved.')).toBeTruthy();
    });

    it('a valid view without the requested name is still "not applied", archived or not', async () => {
      await openOwnerPage();
      svc.update.mockRejectedValue(networkError());
      svc.get.mockResolvedValue(owner(archivedOver));
      type(nameBox(), 'Gemini');
      await click('Save changes');
      expect(screen.getByText(/doesn't appear to have been made/)).toBeTruthy();
    });

    const envelopes = (project: Record<string, unknown>): Array<[string, { status: number; data: unknown }]> => [
      ['an extra outer key', { status: 200, data: { project, unexpected: true } }],
      ['no outer `project` key', { status: 200, data: project }],
      ['a status other than 200', { status: 204, data: { project } }],
      ['an array as the project', { status: 200, data: { project: [] } }],
      ['an extra key inside the project', { status: 200, data: { project: { ...project, extra: 1 } } }],
    ];
    it.each(envelopes(owner({ name: 'Gemini' })))('rename, %s: no evidence, unresolved, no retry', async (_label, whole) => {
      await openOwnerPage();
      svc.update.mockRejectedValue(networkError());
      svc.getAnswer.mockResolvedValue(whole);
      type(nameBox(), 'Gemini');
      await click('Save changes');
      expect(screen.getByText(/couldn't confirm whether the change was made/)).toBeTruthy();
      expect(screen.queryByText('Saved.')).toBeNull();
      expect(saveButton().disabled).toBe(true);
      expect(svc.update).toHaveBeenCalledTimes(1);
    });

    it.each(envelopes(owner(archivedOver)))('archive, %s: no evidence, unresolved', async (_label, whole) => {
      await openOwnerPage();
      svc.archive.mockRejectedValue(networkError());
      svc.getAnswer.mockResolvedValue(whole);
      await click('Archive project…');
      await click('Archive project');
      expect(screen.getByText(/couldn't confirm whether the change was made/)).toBeTruthy();
      expect(screen.queryByText('Project archived.')).toBeNull();
      expect(svc.archive).toHaveBeenCalledTimes(1);
    });

    it('the re-read is the whole-response read, bound to the session that clicked', async () => {
      await openOwnerPage();
      svc.update.mockRejectedValue(networkError());
      svc.get.mockResolvedValue(owner({ name: 'Gemini' }));
      type(nameBox(), 'Gemini');
      await click('Save changes');
      expect(svc.getAnswer).toHaveBeenCalledWith(PID, SESSION_A);
    });
  });

  describe('a re-read that is not a valid owner view is no evidence: unresolved, never "not applied", no retry offered', () => {
    const invalid: Array<[string, unknown]> = [
      ['a malformed 200 (an empty object)', {}],
      ['a project without its required keys', { id: PID, name: 'Apollo' }],
      ['another project\'s id', owner({ id: 'other' })],
      ['a valid project whose role is no longer owner', makeProject({ role: 'member' })],
      ['an unexpected status', owner({ status: 'deleted' })],
      ['an archived status without archivedAt', owner({ status: 'archived', archivedAt: null })],
    ];
    const unresolvedShown = () => {
      expect(screen.getByText(/couldn't confirm whether the change was made/)).toBeTruthy();
      expect(screen.queryByText(/doesn't appear to have been made/)).toBeNull();
      expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
    };

    it.each(invalid)('rename, %s', async (_label, body) => {
      await openOwnerPage();
      svc.update.mockRejectedValue(networkError());
      svc.get.mockResolvedValue(body);
      type(nameBox(), 'Gemini');
      await click('Save changes');
      unresolvedShown();
      expect(saveButton().disabled).toBe(true);
      expect(svc.update).toHaveBeenCalledTimes(1);
    });

    it.each(invalid)('archive, %s', async (_label, body) => {
      await openOwnerPage();
      svc.archive.mockRejectedValue(networkError());
      svc.get.mockResolvedValue(body);
      await click('Archive project…');
      await click('Archive project');
      unresolvedShown();
      expect(svc.archive).toHaveBeenCalledTimes(1);
    });

    it('a valid owner view in the other state is still "not applied" (the contrast)', async () => {
      await openOwnerPage();
      svc.archive.mockRejectedValue(networkError());
      svc.get.mockResolvedValue(owner());
      await click('Archive project…');
      await click('Archive project');
      expect(screen.getByText(/doesn't appear to have been made/)).toBeTruthy();
    });
  });

  it('archive whose answer is lost and whose re-read shows "archived": done', async () => {
    await openOwnerPage();
    svc.archive.mockRejectedValue(networkError());
    svc.get.mockResolvedValue(owner(archivedOver));
    await click('Archive project…');
    await click('Archive project');
    expect(screen.getByText('Project archived.')).toBeTruthy();
    expect(svc.archive).toHaveBeenCalledTimes(1);
  });

  it('a 200 that is not the pinned shape is not believed: re-read, and the re-read decides', async () => {
    await openOwnerPage();
    svc.update.mockResolvedValue({ status: 200, data: { project: { id: PID, name: 'Gemini' } } });
    svc.get.mockResolvedValue(owner());
    type(nameBox(), 'Gemini');
    await click('Save changes');
    expect(svc.get).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/doesn't appear to have been made/)).toBeTruthy();
    expect(screen.queryByText('Saved.')).toBeNull();
  });

  it('the re-read says the exact "Project not found": gone, and the page re-reads and cleans up', async () => {
    await saved();
    await openOwnerPage();
    svc.update.mockRejectedValue(networkError());
    svc.get.mockRejectedValue(projectNotFoundError());
    type(nameBox(), 'Gemini');
    await click('Save changes');
    expect(await screen.findByText(/doesn't exist, or you're not a member/)).toBeTruthy();
    expect(await readProjectCache('a', projectKeys.detail('a', PID))).toBeNull();
  });
});

describe('writes are online only: nothing is queued, stored or sent', () => {
  it('going offline closes the controls; nothing is sent and nothing is stored by trying', async () => {
    await openOwnerPage();
    const before = await storageKeys();
    await act(async () => { setOnline(false); window.dispatchEvent(new Event('offline')); });
    await settle();
    expect(screen.queryByLabelText('Name')).toBeNull(); // the page now shows its saved copy: read only
    expect(svc.update).not.toHaveBeenCalled();
    expect(svc.archive).not.toHaveBeenCalled();
    expect((await storageKeys()).filter((key) => !before.includes(key))).toEqual([]);
  });
});

describe('account safety', () => {
  it('A\'s write is pending when B signs in: B sees no settings at once, A\'s late answer shows nothing, saves nothing and re-reads nothing', async () => {
    await openOwnerPage();
    let release!: (value: unknown) => void;
    svc.update.mockReturnValue(new Promise((resolve) => (release = resolve)));
    type(nameBox(), 'Gemini');
    await click('Save changes');
    svc.get.mockReturnValue(new Promise(() => undefined)); // B's read never answers
    const reads = svc.get.mock.calls.length;
    await signIn('b');
    await settle();
    expect(screen.queryByRole('heading', { name: 'Settings' })).toBeNull();
    await act(async () => release(answer({ name: 'Gemini' })));
    await settle();
    expect(screen.queryByText('Saved.')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Gemini' })).toBeNull();
    expect(svc.get.mock.calls.length).toBe(reads + 1); // only B's own read
    expect((await storageKeys()).filter((key) => key.startsWith('project:a:'))).toEqual([]);
    expect(await readProjectCache('b', projectKeys.detail('b', PID))).toBeNull();
  });

  it('A is unresolved (Check again showing) when B signs in: every committed frame of B shows no settings and no notice', async () => {
    const frames: string[] = [];
    function Probe() {
      const generation = useAuthStore((s) => s.sessionGeneration);
      useLayoutEffect(() => { frames.push(`${generation}|${document.body.textContent}`); });
      return null;
    }
    svc.get.mockResolvedValue(owner());
    render(
      <MemoryRouter initialEntries={[`/projects/${PID}`]}>
        <Routes><Route path="/projects/:projectId" element={<><ProjectDetailPage /><Probe /></>} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Settings' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit details' }));
    svc.update.mockRejectedValue(networkError());
    svc.get.mockRejectedValue(networkError());
    type(nameBox(), 'Gemini');
    await click('Save changes');
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();

    svc.get.mockReturnValue(new Promise(() => undefined));
    frames.length = 0;
    await signIn('b');
    const generationB = String(useAuthStore.getState().sessionGeneration);
    const mine = frames.filter((frame) => frame.startsWith(`${generationB}|`));
    expect(mine.length).toBeGreaterThan(0);
    for (const frame of mine) {
      expect(frame).not.toMatch(/Settings|Check again|couldn't confirm|Gemini|Apollo/);
    }
  });

  it('after B signs in, B\'s own settings work and are bound to B', async () => {
    await openOwnerPage();
    svc.get.mockResolvedValue(owner({ createdBy: 'b' }));
    await signIn('b');
    await screen.findByRole('heading', { name: 'Settings' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit details' }));
    svc.update.mockResolvedValue(answer({ name: 'Gemini', createdBy: 'b' }));
    type(nameBox(), 'Gemini');
    await click('Save changes');
    expect(svc.update).toHaveBeenCalledWith(PID, { name: 'Gemini' }, { userId: 'b', token: 't-b' });
  });
});

describe('the same page pointed at another project', () => {
  it('shows nothing of the first project and offers its settings for no other: the read, its fresh answer and the form belong to one project', async () => {
    const OTHER = 'b'.repeat(24);
    svc.get.mockImplementation((id: string) => (id === PID ? Promise.resolve(owner()) : new Promise(() => undefined)));
    const frames: string[] = [];
    function Probe() {
      useParams(); // re-renders with the route, so every commit after the navigation is recorded
      useLayoutEffect(() => { frames.push(document.body.textContent ?? ''); });
      return null;
    }
    render(
      <MemoryRouter initialEntries={[`/projects/${PID}`]}>
        <Link to={`/projects/${OTHER}`}>go</Link>
        <Routes><Route path="/projects/:projectId" element={<><ProjectDetailPage /><Probe /></>} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Settings' });
    frames.length = 0;
    await act(async () => { fireEvent.click(screen.getByText('go')); });
    await settle();
    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) expect(frame).not.toMatch(/Settings|Apollo|Archive project/);
    expect(screen.getByText('Loading…')).toBeTruthy();
  });
});

// Every source file of this folder, as text (Vite's ?raw glob: no Node typings in the client).
const raw = import.meta.glob('./*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

/** The argument text of every `projectService.<write>(...)` call in a file, balanced over nested parentheses. */
function writeCalls(source: string): string[] {
  const found: string[] = [];
  const start = /projectService\.(create|update|archive|unarchive|leave|removeMember|transferOwnership|invite|revokeInvitation)\(/g;
  for (let match = start.exec(source); match; match = start.exec(source)) {
    let depth = 1;
    let i = match.index + match[0].length;
    const from = i;
    while (i < source.length && depth > 0) {
      if (source[i] === '(') depth += 1;
      else if (source[i] === ')') depth -= 1;
      i += 1;
    }
    found.push(source.slice(from, i - 1));
  }
  return found;
}

describe('the evidence reads are bound to a session too', () => {
  it('every getAnswer / membersAnswer / invitationsAnswer call passes a session', () => {
    const found: string[] = [];
    for (const [file, text] of Object.entries(raw)) {
      if (/\.test\.tsx?$/.test(file) || file.endsWith('testSupport.ts')) continue;
      for (const match of text.matchAll(/projectService\.(getAnswer|membersAnswer|invitationsAnswer)\(([^)]*)\)/g)) found.push(`${file}: ${match[2]}`);
    }
    expect(found.length).toBeGreaterThanOrEqual(4);
    for (const call of found) expect(call).toMatch(/session/);
  });
});

describe('the write service is only ever called bound to a session, and only by the write operations', () => {
  const sources = Object.entries(raw).filter(([file]) => !/\.test\.tsx?$/.test(file) && !file.endsWith('testSupport.ts'));

  it('every call to a write passes a session', () => {
    const found = sources.flatMap(([file, text]) => writeCalls(text).map((args) => ({ file, args })));
    expect(found.length).toBeGreaterThanOrEqual(9);
    for (const call of found) expect(call.args, `${call.file}: ${call.args}`).toMatch(/session/);
  });

  it('only the operations and the create form call a write', () => {
    const files = sources.filter(([, text]) => writeCalls(text).length > 0).map(([file]) => file).sort();
    expect(files).toEqual(['./NewProjectForm.tsx', './projectInvitationOps.ts', './projectMemberOps.ts', './projectSettingsOps.ts']);
  });
});
