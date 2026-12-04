import { ReactElement, ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { afterRegistrationPath } from '../invitations/pendingInvitation';
import { useLaunch } from '../launch/launchContext';
import { returnPathFrom } from '../launch/returnPath';
import LaunchHoldPage from '../pages/LaunchHoldPage';
import WaitingRoomPage from '../pages/WaitingRoomPage';
import { hasCompletedOnboarding } from '../utils/authSession';

type AuthEntryRouteProps = {
  children: ReactNode;
  /** After registering, a first-time user is taken to onboarding rather than the dashboard. */
  onboardingAware?: boolean;
};

/**
 * Wraps the public sign-in routes (login, register, forgot and reset password) with the SAME launch contract as
 * `ProtectedRoute` (Issue #49), so a session the launch does not trust cannot use them to step around the waiting room.
 * It renders what `decision.access` allows and decides nothing else; the pages themselves hold no launch policy.
 *   app           already in (including just now, on this page): go to the stored destination, or the dashboard. This
 *                 redirect runs as soon as the session appears and wins over a navigation the page makes itself, so the
 *                 return path has to be honoured here. Registration ignores it (onboarding first), except that a held
 *                 invitation (P4b) is accepted first.
 *   hold          the quiet "checking" screen
 *   waiting-room  the waiting room: an unverified session is never shown a form while the server is unavailable
 *   login         the sign-in page (signed out, rejected, or an unconfirmed session the server has answered for)
 */
export default function AuthEntryRoute({ children, onboardingAware = false }: AuthEntryRouteProps): ReactElement {
  const { decision } = useLaunch();
  const location = useLocation();

  switch (decision.access) {
    case 'app':
      if (onboardingAware) return <Navigate to={afterRegistrationPath(hasCompletedOnboarding() ? '/dashboard' : '/onboarding')} replace />;
      return <Navigate to={returnPathFrom(location.state)} replace />;
    case 'hold':
      return <LaunchHoldPage />;
    case 'waiting-room':
      return <WaitingRoomPage />;
    case 'login':
      return <>{children}</>;
    default: {
      const unhandled: never = decision.access;
      return unhandled;
    }
  }
}
