import axios from 'axios';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { signOut } from '../auth/signOut';
import { useLaunch } from '../launch/launchContext';
import LaunchHoldPage from '../pages/LaunchHoldPage';
import WaitingRoomPage from '../pages/WaitingRoomPage';
import { recordFeatureStatus } from '../projects/projectsFeature';
import type { Project } from '../projects/types';
import { captureSession, isSameSession } from '../services/api';
import { useAuthStore } from '../store/authStore';
import { hasCompletedOnboarding } from '../utils/authSession';
import { invitationService } from './invitationService';
import {
  clearPendingInvitation,
  getPendingInvitation,
  INVITATION_ACCEPT_PATH,
  lastArrivalWasMalformed,
  takeInvitationFromAddress,
} from './pendingInvitation';
import styles from './invitations.module.css';

/**
 * The page an invitation e-mail opens (`/invitations/accept#token=...`, P4b). It is NOT wrapped in ProtectedRoute: that guard's
 * redirect would drop the fragment, and a signed-out visitor needs this page. It follows the same launch rule by `access`.
 *
 * Joining is an explicit button, never on load, and the page does not say which project it is (the server has no preview, D11):
 * it shows who you are signed in as, because the server decides from the invited e-mail address, and it answers a wrong account
 * exactly like an unusable invitation. The token stays held across every refusal that could be tried again or from another
 * account, and goes only after success, an explicit dismissal or an ordinary sign-out.
 */

type Problem = 'invalid' | 'archived' | 'full' | 'rate-limited' | 'unavailable' | 'backlog' | 'not-enabled' | 'unreachable' | 'failed';
type View =
  | { kind: 'ready' }
  | { kind: 'joining' }
  | { kind: 'joined'; project: Project; alreadyMember: boolean }
  | { kind: 'problem'; problem: Problem }
  | { kind: 'dismissed' };

export function problemFrom(error: unknown): Problem {
  if (!axios.isAxiosError(error) || !error.response) return 'unreachable';
  const { status, data } = error.response;
  const code = typeof data?.code === 'string' ? data.code : null;
  if (status === 400 && code === 'INVITATION_INVALID') return 'invalid';
  if (status === 409 && code === 'PROJECT_ARCHIVED') return 'archived';
  if (status === 409 && code === 'MEMBER_LIMIT_REACHED') return 'full';
  if (status === 429) return 'rate-limited';
  if (status === 503 && code === 'TRANSACTIONS_UNAVAILABLE') return 'unavailable';
  if (status === 503 && code === 'ACTIVITY_BACKLOG') return 'backlog';
  if (status === 404) return 'not-enabled';
  if (status >= 500) return 'unreachable';
  return 'failed';
}

const PROBLEM_TEXT: Record<Problem, string> = {
  invalid: 'This invitation is invalid, has expired, or was sent to a different e-mail address than the one you are signed in with.',
  archived: 'This project is archived right now, so it cannot accept new members. Try again when it is active again.',
  full: 'This project has reached its member limit. Try again later, or ask the project owner.',
  'rate-limited': 'Too many attempts. Wait a few minutes and try again.',
  unavailable: 'Joining projects is not available on this server right now. Try again later.',
  backlog: 'Nothing was changed: joining could not be recorded right now. Try again in a moment.',
  'not-enabled': 'Projects are not enabled on this server.',
  unreachable: "Couldn't reach the server. Check your connection and try again.",
  failed: 'Something went wrong. Try again.',
};
// Problems where trying the same invitation again can succeed. "invalid" is retried only with another account.
const RETRYABLE: ReadonlySet<Problem> = new Set<Problem>(['archived', 'full', 'rate-limited', 'unavailable', 'backlog', 'unreachable', 'failed']);

export default function InvitationAcceptPage() {
  const { decision } = useLaunch();
  const [, rerender] = useState(0);

  // A link opened in a tab that already shows this page changes only the fragment (no page load, so main.tsx never sees it):
  // take it, and scrub it, whenever the fragment changes, before anything is shown.
  const { hash } = useLocation();
  useLayoutEffect(() => {
    if (takeInvitationFromAddress() !== 'none') rerender((n) => n + 1);
  }, [hash]);

  switch (decision.access) {
    case 'hold':
      return <LaunchHoldPage />;
    case 'waiting-room':
      return <WaitingRoomPage />;
    case 'login':
      return <SignedOut onDismiss={() => rerender((n) => n + 1)} />;
    case 'app':
      return <Signed />;
    default: {
      const unhandled: never = decision.access;
      return unhandled;
    }
  }
}

function NoInvitation({ signedIn }: { signedIn: boolean }) {
  const damaged = lastArrivalWasMalformed();
  return (
    <main className={styles.page}>
      <section className={styles.card}>
        <h1>{damaged ? 'This invitation link is damaged' : 'No invitation here'}</h1>
        <p>
          {damaged
            ? 'The link is incomplete. Open the link in your invitation e-mail again, or ask for a new invitation.'
            : 'Open the link in your invitation e-mail to join a project.'}
        </p>
        <div className={styles.actions}>
          <Link to={signedIn ? '/projects' : '/login'}>{signedIn ? 'Go to projects' : 'Sign in'}</Link>
        </div>
      </section>
    </main>
  );
}

function SignedOut({ onDismiss }: { onDismiss: () => void }) {
  if (!getPendingInvitation()) return <NoInvitation signedIn={false} />;
  const from = { from: INVITATION_ACCEPT_PATH };
  return (
    <main className={styles.page}>
      <section className={styles.card}>
        <h1>You've been invited to a project</h1>
        <p>Sign in, or create an account, with the e-mail address the invitation was sent to. You'll come back here to join.</p>
        <div className={styles.actions}>
          <Link to="/login" state={from}>Sign in</Link>
          <Link to="/register" state={from}>Create an account</Link>
          <button
            type="button"
            onClick={() => {
              clearPendingInvitation();
              onDismiss();
            }}
          >
            Dismiss invitation
          </button>
        </div>
      </section>
    </main>
  );
}

function Signed() {
  const navigate = useNavigate();
  const email = useAuthStore((s) => s.user?.email ?? '');
  const [view, setView] = useState<View>({ kind: 'ready' });
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  // The request in flight, by identity. A finished request releases the lock only if it is still the one holding it, so an old
  // account's late answer can never free (or disturb) a newer request.
  const sending = useRef<symbol | null>(null);
  const sessionNow = useAuthStore((s) => s.sessionGeneration);
  const [, rerender] = useState(0);

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  // The session changed under this page (account B signed in without the page unmounting): whatever A was doing here is over.
  // Forget A's request and show B a fresh, usable page.
  useEffect(() => {
    sending.current = null;
    setView({ kind: 'ready' });
  }, [sessionNow]);

  const token = getPendingInvitation();
  if (!token && view.kind !== 'joined' && view.kind !== 'dismissed') return <NoInvitation signedIn />;

  const join = async () => {
    const held = getPendingInvitation();
    if (!held || sending.current) return;
    const mine = Symbol('join');
    sending.current = mine;
    const session = captureSession();
    const generation = useAuthStore.getState().sessionGeneration;
    setView({ kind: 'joining' });
    // An answer belongs to the session that asked. If the account changed meanwhile, nothing it says is shown or acted on.
    const stillMine = () => useAuthStore.getState().sessionGeneration === generation && isSameSession(captureSession(), session);
    try {
      const answer = await invitationService.accept(held, session);
      if (!stillMine()) return;
      clearPendingInvitation();
      recordFeatureStatus('enabled', generation);
      setView({ kind: 'joined', project: answer.project, alreadyMember: answer.alreadyMember });
    } catch (error) {
      if (!stillMine()) return;
      setView({ kind: 'problem', problem: problemFrom(error) });
    } finally {
      if (sending.current === mine) sending.current = null;
    }
  };

  const useAnotherAccount = () => {
    // Ends this session only: the invitation is kept for the next account (an ordinary sign-out would forget it).
    useAuthStore.getState().clearAuth();
    navigate('/login', { replace: true, state: { from: INVITATION_ACCEPT_PATH } });
  };

  const dismiss = () => {
    clearPendingInvitation();
    setView({ kind: 'dismissed' });
    rerender((n) => n + 1);
  };

  if (view.kind === 'joined') {
    return (
      <main className={styles.page}>
        <section className={styles.card} role="status">
          <h1>{view.alreadyMember ? "You're already a member" : 'You joined the project'}</h1>
          <p><strong>{view.project.name}</strong></p>
          <div className={styles.actions}>
            <Link to={`/projects/${view.project.id}`}>Open project</Link>
            {hasCompletedOnboarding() ? null : <Link to="/onboarding">Finish setting up your account</Link>}
          </div>
        </section>
      </main>
    );
  }

  if (view.kind === 'dismissed') {
    return (
      <main className={styles.page}>
        <section className={styles.card} role="status">
          <h1>Invitation dismissed</h1>
          <div className={styles.actions}><Link to="/projects">Go to projects</Link></div>
        </section>
      </main>
    );
  }

  const problem = view.kind === 'problem' ? view.problem : null;
  return (
    <main className={styles.page}>
      <section className={styles.card}>
        <h1>Join a project</h1>
        <p className={styles.muted}>Signed in as <strong>{email}</strong></p>
        <p>You've been invited to a project. It is only for the e-mail address the invitation was sent to.</p>
        {problem ? <p role="alert">{PROBLEM_TEXT[problem]}</p> : null}
        {!online ? <p role="status">You're offline. Joining needs a connection.</p> : null}
        <div className={styles.actions}>
          {problem !== 'invalid' ? (
            <button type="button" onClick={join} disabled={view.kind === 'joining' || !online}>
              {view.kind === 'joining' ? 'Joining…' : problem && RETRYABLE.has(problem) ? 'Try again' : 'Join project'}
            </button>
          ) : null}
          <button type="button" onClick={useAnotherAccount}>Use another account</button>
          <button type="button" onClick={dismiss}>Dismiss invitation</button>
        </div>
      </section>
    </main>
  );
}
