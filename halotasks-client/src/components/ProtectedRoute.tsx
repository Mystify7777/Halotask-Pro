import { ReactElement, ReactNode, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useLaunch } from '../launch/launchContext';
import LaunchHoldPage from '../pages/LaunchHoldPage';
import WaitingRoomPage from '../pages/WaitingRoomPage';
import { useAuthStore } from '../store/authStore';

type ProtectedRouteProps = { children: ReactNode };

/**
 * Wraps any route that requires authentication. It does not decide anything: it renders what the launch decision allows
 * (Issue #49), by `access` and never by `state`, which is what keeps the policy in one place.
 *   app           the protected page
 *   hold          a quiet "checking" screen: nothing protected, nothing alarming (a decision is still pending)
 *   waiting-room  the explanation + wait experience (the session cannot be trusted and the server is not reachable)
 *   login         /login, remembering the intended destination (path, query and fragment) so sign-in can return there.
 *                 Not when a session ended while this guard was on screen (sign out, a rejected or expired token): that page
 *                 belongs to the account that left, so it is not saved for the next one. A reload or a Back navigation
 *                 afterwards is a new visit (see docs/context.md, "Returning after sign-in").
 */
export default function ProtectedRoute({ children }: ProtectedRouteProps): ReactElement {
  const { decision } = useLaunch();
  const location = useLocation();
  const token = useAuthStore((state) => state.token);
  // What this guard has been on screen for. A session ended here if the guard has shown the app (covers a token that expires
  // and stays in the store), or it has seen a token and now there is none (for example signing out from the waiting room).
  // Whichever guard is on screen when a session ends has rendered with that session itself, so this does not depend on the
  // router keeping one guard across protected pages. The flags only ever turn on, and are set during render (React's pattern
  // for state that follows from what is being rendered: it renders again at once, before anything is committed).
  const [seen, setSeen] = useState({ token: false, app: false });
  const sawToken = seen.token || Boolean(token);
  const sawApp = seen.app || decision.access === 'app';
  if (sawToken !== seen.token || sawApp !== seen.app) setSeen({ token: sawToken, app: sawApp });
  const sessionEnded = decision.access === 'login' && (sawApp || (sawToken && !token));

  switch (decision.access) {
    case 'app':
      return <>{children}</>;
    case 'hold':
      return <LaunchHoldPage />;
    case 'waiting-room':
      return <WaitingRoomPage />;
    case 'login':
      return (
        <Navigate
          to="/login"
          replace
          state={sessionEnded ? null : { from: `${location.pathname}${location.search}${location.hash}` }}
        />
      );
    default: {
      const unhandled: never = decision.access;
      return unhandled;
    }
  }
}
