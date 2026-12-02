import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

// AI creation sends one request per draft with whatever token is current; a session change while it runs ends it.
const api = vi.hoisted(() => ({ parseTasks: vi.fn(), createTask: vi.fn() }));
vi.mock('../services/aiService', () => ({ aiService: { parseTasks: api.parseTasks } }));
vi.mock('../services/taskService', () => ({ taskService: { createTask: api.createTask } }));

import { useAiTaskCreation } from './useAiTaskCreation';
import { useAuthStore } from '../store/authStore';
import { makeTask } from '../test/taskFactory';

const session = (id: string) => ({ token: `t-${id}`, user: { id, name: id, email: `${id}@x.test` } });
beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ token: null, user: null, sessionGeneration: 0 });
  useAuthStore.getState().setAuth(session('a'));
});

const start = async (persistTasks: () => void, drafts = [{ title: 'one' }, { title: 'two' }, { title: 'three' }]) => {
  api.parseTasks.mockResolvedValue(drafts);
  const view = renderHook(() => useAiTaskCreation({ persistTasks, isOnline: true, setStatusInfo: vi.fn(), setStatusError: vi.fn() }));
  act(() => view.result.current.openAi());
  act(() => view.result.current.setAiPrompt('three things'));
  await act(async () => { await view.result.current.parsePrompt(); });
  return view;
};

it('the session ending while drafts are being created stops the rest and stores none of them', async () => {
  const persist = vi.fn();
  const view = await start(persist);
  let release!: () => void;
  api.createTask.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({ task: makeTask({ _id: 'x1', title: 'one' }) }))));
  api.createTask.mockResolvedValue({ task: makeTask({ _id: 'x2', title: 'later' }) });
  let done!: Promise<void>;
  act(() => { done = view.result.current.createAll(); });
  await act(async () => { await Promise.resolve(); });
  act(() => { useAuthStore.getState().clearAuth(); useAuthStore.getState().setAuth(session('b')); });
  await act(async () => { release(); await done; });
  expect(api.createTask).toHaveBeenCalledTimes(1); // the second and third draft were never sent under B's token
  expect(persist).not.toHaveBeenCalled();
});

it('control: with no session change every draft is created and stored', async () => {
  const persist = vi.fn();
  const view = await start(persist);
  api.createTask.mockResolvedValue({ task: makeTask({ _id: 'x', title: 't' }) });
  await act(async () => { await view.result.current.createAll(); });
  expect(api.createTask).toHaveBeenCalledTimes(3);
  expect(persist).toHaveBeenCalledTimes(1);
});

it('the session changing during the LAST draft stores nothing either', async () => {
  const persist = vi.fn();
  const view = await start(persist, [{ title: 'only' }]);
  let release!: () => void;
  api.createTask.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({ task: makeTask({ _id: 'x1', title: 'only' }) }))));
  let done!: Promise<void>;
  act(() => { done = view.result.current.createAll(); });
  await act(async () => { await Promise.resolve(); });
  act(() => { useAuthStore.getState().clearAuth(); useAuthStore.getState().setAuth(session('b')); });
  await act(async () => { release(); await done; });
  expect(persist).not.toHaveBeenCalled();
});
