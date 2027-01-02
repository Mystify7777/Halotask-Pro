import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { signOut } from '../auth/signOut';
import { useAuthStore } from '../store/authStore';
import { useProjectsFeature } from '../projects/projectsFeature';
import { useTimeGreeting } from '../utils/greeting';
import { useFloatingControls } from '../hooks/useFloatingControls';
import DraggableFloatingControl from './shared/DraggableFloatingControl';
import LaunchStatusLine from './LaunchStatusLine';
import styles from './AppLayout.module.css';

type OrbData = { xp: number; stage: string; xpToNext: number; progressPct: number };
type OrbContextValue = {
  register: (fn: () => void) => () => void;
  setOrbData: (data: OrbData) => void;
};
const OrbContext = createContext<OrbContextValue>({
  register: () => () => {},
  setOrbData: () => {},
});

export function useRegisterOrbTap(fn: () => void): void {
  const { register } = useContext(OrbContext);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    return register(() => fnRef.current());
  }, [register]);
}

export function useUpdateOrbData(data: OrbData): void {
  const { setOrbData } = useContext(OrbContext);

  useEffect(() => {
    setOrbData(data);
  }, [data.xp, data.stage, data.xpToNext, data.progressPct, setOrbData]);
}

const NAV_ITEMS = [
  { id: 'tasks', label: 'Tasks', emoji: '✅', path: '/dashboard' },
  { id: 'insights', label: 'Insights', emoji: '📊', path: '/dashboard/insights' },
  { id: 'reminders', label: 'Reminders', emoji: '🔔', path: '/dashboard/reminders' },
  { id: 'settings', label: 'Settings', emoji: '⚙️', path: '/dashboard/settings' },
] as const;

type NavId = (typeof NAV_ITEMS)[number]['id'];

function TreeOrbSvg() {
  return (
    <svg width="36" height="36" viewBox="0 0 36 36" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <rect x="16" y="24" width="4" height="9" rx="2" fill="#A1887F" />
      <ellipse cx="18" cy="20" rx="10" ry="9" fill="#66BB6A" />
      <ellipse cx="11" cy="22" rx="7" ry="6" fill="#81C784" />
      <ellipse cx="25" cy="22" rx="7" ry="6" fill="#81C784" />
      <ellipse cx="18" cy="13" rx="8" ry="7" fill="#A5D6A7" />
      <circle cx="22" cy="18" r="2" fill="#FF8A65" opacity="0.9" />
      <circle cx="15" cy="21" r="1.5" fill="#FF8A65" opacity="0.9" />
      <circle cx="19" cy="24" r="1.5" fill="#FFCC02" opacity="0.9" />
    </svg>
  );
}

type AppLayoutProps = { children: React.ReactNode };

export default function AppLayout({ children }: AppLayoutProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const user = useAuthStore((s) => s.user);
  // Shown only once the server has said projects exist (or this account has a saved project list): see projectsFeature.ts.
  const projectsEnabled = useProjectsFeature() === 'enabled';

  const [orbTooltipVisible, setOrbTooltipVisible] = useState(false);
  const [tooltipTimer, setTooltipTimer] = useState<ReturnType<typeof setTimeout> | null>(null);
  const [orbData, setOrbData] = useState<OrbData>({ xp: 0, stage: 'Seed', xpToNext: 100, progressPct: 0 });

  const orbHandlerRef = useRef<(() => void) | null>(null);
  const orbContextValue = useMemo<OrbContextValue>(() => ({
    register: (fn) => {
      orbHandlerRef.current = fn;
      return () => {
        orbHandlerRef.current = null;
      };
    },
    setOrbData,
  }), [setOrbData]);

  const activeNav: NavId = (() => {
    if (location.pathname.includes('insights')) return 'insights';
    if (location.pathname.includes('reminders')) return 'reminders';
    if (location.pathname.includes('settings')) return 'settings';
    return 'tasks';
  })();

  const handleLogout = () => {
    signOut();
    navigate('/login', { replace: true });
  };

  const handleOrbTap = () => {
    const isMobile = window.matchMedia('(max-width: 767px)').matches;

    if (orbHandlerRef.current && isMobile) {
      orbHandlerRef.current();
      return;
    }

    if (tooltipTimer) clearTimeout(tooltipTimer);
    setOrbTooltipVisible(true);
    const id = setTimeout(() => setOrbTooltipVisible(false), 1500);
    setTooltipTimer(id);
  };

  const greeting = useTimeGreeting();
  const { controls, setPosition, setHidden } = useFloatingControls();
  const orbPrefs = controls['growth-orb'];
  const fabPrefs = controls['quick-add'];
  const orbOnRight =
    orbPrefs.position !== null &&
    typeof window !== 'undefined' &&
    orbPrefs.position.x > window.innerWidth / 2;

  return (
    <OrbContext.Provider value={orbContextValue}>
    <div className={`app-shell ${styles.shell}`}>
      <header className={`top-nav ${styles.header}`}>
        <div className="brand">
          <img src="/title_image.png" alt="HaloTasks" className={styles.titleImage} />
          <div>
            <h1 className={styles.brandName}>halotask</h1>
            <p className={styles.brandGreeting}>{greeting}{user?.name ? `, ${user.name.split(' ')[0]}` : ''} 👋</p>
          </div>
        </div>

        {/* Desktop-only nav — hidden on mobile via CSS module */}
        <nav className={styles.desktopNav} aria-label="Desktop navigation">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`${styles.desktopNavLink} ${activeNav === item.id ? styles.desktopNavLinkActive : ''}`}
              onClick={() => navigate(item.path)}
              aria-current={activeNav === item.id ? 'page' : undefined}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="user-actions">
          {projectsEnabled ? (
            <button type="button" onClick={() => navigate('/projects')}>
              Projects
            </button>
          ) : null}
          <button
            type="button"
            className={styles.logoutBtn}
            onClick={handleLogout}
            aria-label="Sign out"
          >
            Sign out
          </button>
        </div>
      </header>

      <LaunchStatusLine />

      <main className={`main-grid ${styles.main}`}>{children}</main>

      <DraggableFloatingControl
        id="growth-orb"
        label="Growth Tree"
        className={`orb-wrap ${styles.orbWrap}${orbOnRight ? ' orb-wrap--flip' : ''}`}
        position={orbPrefs.position}
        hidden={orbPrefs.hidden}
        onPositionChange={(pos) => setPosition('growth-orb', pos)}
        onHide={() => setHidden('growth-orb', true)}
      >
        <button
          type="button"
          className="orb"
          onClick={handleOrbTap}
          aria-label={`Growth tree - ${orbData.stage}, ${orbData.xp} XP. Tap for details.`}
        >
          <TreeOrbSvg />
          <div className="orb-xp">
            <span>{orbData.xp} XP · {orbData.stage}</span>
          </div>
        </button>

        <div className={`orb-tooltip ${orbTooltipVisible ? 'visible' : ''}`} aria-live="polite">
          <p className="orb-ttl">🌱 {orbData.stage}</p>
          <p className="orb-sub">{orbData.xpToNext} XP to next stage</p>
          <div className="orb-prog">
            <div className="progress-bar-wrap">
              <div className="progress-bar" style={{ width: `${orbData.progressPct}%` }} />
            </div>
          </div>
        </div>
      </DraggableFloatingControl>

      <DraggableFloatingControl
        id="quick-add"
        label="Quick Add"
        className={`fab-wrap ${styles.fabWrap}${activeNav === 'tasks' ? ` ${styles.fabHiddenOnDesktop}` : ''}`}
        position={fabPrefs.position}
        hidden={fabPrefs.hidden}
        onPositionChange={(pos) => setPosition('quick-add', pos)}
        onHide={() => setHidden('quick-add', true)}
      >
        <button
          type="button"
          className={`fab ${styles.fab}`}
          aria-label="Add new task"
          onClick={() => {
            navigate('/dashboard', { state: { openCreate: true } });
          }}
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <path d="M10 3v14M3 10h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </DraggableFloatingControl>

      <nav className="bottom-nav" aria-label="Main navigation">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`nav-item ${activeNav === item.id ? 'active' : ''}`}
            onClick={() => navigate(item.path)}
            aria-current={activeNav === item.id ? 'page' : undefined}
          >
            <span className="nav-item-icon" aria-hidden="true">{item.emoji}</span>
            <span className="nav-item-label">{item.label}</span>
          </button>
        ))}
      </nav>
    </div>
    </OrbContext.Provider>
  );
}