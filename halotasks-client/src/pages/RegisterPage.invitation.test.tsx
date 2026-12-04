import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Creating an account (P4b): with an invitation held the person is taken to the accept page first; without one, registration
// goes to onboarding exactly as before. The page's own navigation is tested alone here (no guard to take over from it).
const register = vi.hoisted(() => vi.fn());
vi.mock('../services/authService', () => ({ authService: { register, login: vi.fn() } }));

import { clearPendingInvitation, setPendingInvitation } from '../invitations/pendingInvitation';
import { useAuthStore } from '../store/authStore';
import RegisterPage from './RegisterPage';

const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
let here = '';
function Where() {
  here = useLocation().pathname;
  return null;
}

const submit = async () => {
  register.mockResolvedValueOnce({ token: 't', user: { id: 'n', name: 'New', email: 'n@x.test' } });
  fireEvent.change(screen.getByLabelText(/name/i, { selector: 'input[type="text"], input:not([type])' }), { target: { value: 'New' } });
  fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'n@x.test' } });
  const passwords = screen.getAllByLabelText(/password/i);
  fireEvent.change(passwords[0], { target: { value: 'secret12' } });
  fireEvent.change(passwords[1], { target: { value: 'secret12' } });
  await act(async () => { fireEvent.submit(screen.getByRole('button', { name: /create|sign up|register/i }).closest('form')!); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

const mount = () =>
  render(
    <MemoryRouter initialEntries={['/register']}>
      <Where />
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/onboarding" element={<p>ONBOARDING</p>} />
        <Route path="/invitations/accept" element={<p>ACCEPT</p>} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  register.mockReset();
  sessionStorage.clear();
  clearPendingInvitation();
  useAuthStore.setState({ token: null, user: null, sessionGeneration: 0 });
});

describe('after registering', () => {
  it('with an invitation held: the accept page first', async () => {
    setPendingInvitation(TOKEN);
    mount();
    await submit();
    expect(here).toBe('/invitations/accept');
  });

  it('without one: onboarding, as always', async () => {
    mount();
    await submit();
    expect(here).toBe('/onboarding');
  });
});
