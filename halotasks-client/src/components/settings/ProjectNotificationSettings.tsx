import { useEffect, useState } from 'react';
import { captureSession, getApiErrorMessage, isSameSession, isSessionChangedError, type BoundSession } from '../../services/api';
import { notificationPrefsService } from '../../projects/notificationPrefs';
import { useOnline } from '../../projects/useOnline';
import { useAuthStore } from '../../store/authStore';

type LoadState = 'loading' | 'ready' | 'failed';

/** Whether this browser can show a push and the user already allowed notifications (read at render time; nothing is requested). */
const browserCanReceivePush = (): boolean =>
  typeof window !== 'undefined' &&
  'Notification' in window &&
  'serviceWorker' in navigator &&
  'PushManager' in window &&
  Notification.permission === 'granted';

/**
 * "Project notifications" (P8c): one explicit opt-in, default OFF, that lives on the server because the server sends the push while
 * this browser may be closed. It only ever shows what the server last confirmed; a failed save changes nothing on screen.
 *
 * It NEVER asks for notification permission and NEVER subscribes: those stay with the personal reminder code. Turning it ON needs
 * a browser that supports push with permission already granted; turning it OFF is always allowed (when online). Online only.
 * There is no email control (email is P8d).
 */
export default function ProjectNotificationSettings() {
  const userId = useAuthStore((s) => s.user?.id);
  const token = useAuthStore((s) => s.token);
  const online = useOnline();
  const [push, setPush] = useState(false);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const session = captureSession();
    if (!userId || !session) return;
    let cancelled = false;
    setLoadState('loading');
    notificationPrefsService
      .read(session)
      .then((prefs) => {
        if (cancelled) return;
        if (!prefs) {
          setLoadState('failed');
          return;
        }
        setPush(prefs.push);
        setLoadState('ready');
      })
      .catch((failure) => {
        if (!cancelled && !isSessionChangedError(failure)) setLoadState('failed');
      });
    return () => {
      cancelled = true;
    };
  }, [userId, token]);

  const save = async (next: boolean) => {
    const session: BoundSession | null = captureSession();
    if (saving || !session) return;
    setSaving(true);
    setError(null);
    try {
      const stored = await notificationPrefsService.write(session, next);
      if (!isSameSession(captureSession(), session)) return;
      if (stored) setPush(stored.push);
      else setError('Your project notification setting could not be confirmed. Reload this page to see what is saved.');
    } catch (failure) {
      if (isSessionChangedError(failure) || !isSameSession(captureSession(), session)) return;
      setError(getApiErrorMessage(failure, 'Could not save your project notification setting. Your previous setting is unchanged.'));
    } finally {
      setSaving(false);
    }
  };

  const heading = <h2 id="project-notifications-heading">Project notifications</h2>;

  if (loadState === 'loading') {
    return (
      <section className="settings-section panel" aria-labelledby="project-notifications-heading">
        {heading}
        <p className="setting-desc">Loading your project notification setting…</p>
      </section>
    );
  }

  if (loadState === 'failed') {
    return (
      <section className="settings-section panel" aria-labelledby="project-notifications-heading">
        {heading}
        <p className="setting-desc" role="alert">
          Your project notification setting could not be loaded. It needs a connection to the server; try again later.
        </p>
      </section>
    );
  }

  const canEnable = browserCanReceivePush();
  // Switching ON needs push to be ready here; switching OFF is always possible.
  const disabled = saving || !online || (!push && !canEnable);

  return (
    <section className="settings-section panel" aria-labelledby="project-notifications-heading">
      {heading}
      <div className="setting-row setting-row--top">
        <div className="setting-info">
          <label htmlFor="project-notifications-push" className="setting-label" style={{ cursor: 'pointer' }}>
            Notify me when I am assigned a task
          </label>
          <span id="project-notifications-push-desc" className="setting-desc">
            Off by default. Sends a push notification to your browsers when someone else assigns you a task in a project. Nothing is
            sent for tasks you assign to yourself.
          </span>
        </div>
        <label className="toggle-switch">
          <input
            id="project-notifications-push"
            type="checkbox"
            checked={push}
            disabled={disabled}
            aria-describedby="project-notifications-push-desc"
            onChange={(event) => void save(event.target.checked)}
          />
          <span className="toggle-track"><span className="toggle-thumb" /></span>
        </label>
      </div>
      {!canEnable && (
        <p className="setting-desc" role="note">
          Browser notifications are not enabled here, so this cannot be turned on yet. Turn on reminders in this browser first (this
          switch does not ask for permission itself).
        </p>
      )}
      {!online && (
        <p className="setting-desc" role="note">
          You are offline. This setting can only be changed while you are connected.
        </p>
      )}
      {error && <p className="setting-desc" role="alert">{error}</p>}
    </section>
  );
}
