import 'fake-indexeddb/auto';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearProjectCache, projectKeys } from './projectCache';
import { useProjectRead } from './useProjectRead';
import type { Project } from './types';
import { makeProject, PID, resetAuth, setOnline, settle, signIn } from './testSupport';

// `invalidate` forgets the last server answer in the SAME commit and asks again: what depends on `fresh` (owner controls after an
// ownership transfer) is never rendered from the forgotten answer, not even for one frame.
const fetchProject = vi.fn();
let frames: Array<{ role: string | null; kind: string }> = [];

function Probe() {
  const read = useProjectRead<Project>({
    scope: 'project',
    routeUrl: `/api/projects/${PID}`,
    projectId: PID,
    cacheKey: (account) => projectKeys.detail(account, PID),
    fetch: () => fetchProject(),
  });
  useLayoutEffect(() => { frames.push({ role: read.fresh?.data.role ?? null, kind: read.state.kind }); });
  return <button type="button" onClick={read.invalidate}>invalidate</button>;
}

beforeEach(async () => {
  fetchProject.mockReset();
  frames = [];
  setOnline(true);
  resetAuth();
  signIn('a');
  await clearProjectCache();
  await settle();
});

describe('invalidate', () => {
  it('drops the fresh answer in the very commit it is called in, shows nothing of it until a newer answer, then trusts that one', async () => {
    fetchProject.mockResolvedValue(makeProject({ role: 'owner' }));
    render(<MemoryRouter><Probe /></MemoryRouter>);
    await settle();
    expect(frames[frames.length - 1]).toEqual({ role: 'owner', kind: 'fresh' });

    let release!: (value: unknown) => void;
    fetchProject.mockReturnValue(new Promise((resolve) => (release = resolve)));
    const mark = frames.length;
    await act(async () => { fireEvent.click(screen.getByText('invalidate')); });
    await settle();
    const during = frames.slice(mark);
    expect(during.length).toBeGreaterThan(0);
    for (const frame of during) expect(frame.role).toBeNull(); // no frame, not even the first, still says owner
    expect(during[during.length - 1].kind).toBe('loading');

    await act(async () => { release(makeProject({ role: 'member' })); });
    await settle();
    expect(frames[frames.length - 1]).toEqual({ role: 'member', kind: 'fresh' });
  });

  it('a failed re-read leaves nothing fresh behind (the old owner answer does not come back)', async () => {
    fetchProject.mockResolvedValue(makeProject({ role: 'owner' }));
    render(<MemoryRouter><Probe /></MemoryRouter>);
    await settle();
    fetchProject.mockRejectedValue(new Error('offline'));
    const mark = frames.length;
    await act(async () => { fireEvent.click(screen.getByText('invalidate')); });
    await settle();
    for (const frame of frames.slice(mark)) expect(frame.role).toBeNull();
  });
});
