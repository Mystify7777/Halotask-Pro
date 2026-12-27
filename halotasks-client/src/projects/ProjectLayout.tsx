import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { signOut } from '../auth/signOut';
import { useAuthStore } from '../store/authStore';
import styles from './projects.module.css';

const navClass = ({ isActive }: { isActive: boolean }) => `${styles.navLink}${isActive ? ` ${styles.navLinkActive}` : ''}`;

/**
 * The frame of every /projects page. It shares the Personal workspace's brand header (Issue #84) but has contents of its own (Q3):
 * the dashboard's status line says changes are saved and sync later, which is false for projects, whose offline copy is read only.
 * The brand name is not a heading: each page below supplies the one h1.
 */
export default function ProjectLayout() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);

  return (
    <div className={`app-shell ${styles.shell}`}>
      <header className={`top-nav ${styles.header}`}>
        <div className="brand">
          <img src="/title_image.png" alt="HaloTasks" className={styles.titleImage} />
          <div>
            <span className={styles.brandName}>halotask</span>
            <p className={styles.brandSub}>Projects</p>
          </div>
        </div>

        <nav className={styles.switch} aria-label="Workspace">
          <Link to="/dashboard" className={styles.switchLink}>Personal</Link>
          <Link to="/projects" aria-current="true" className={`${styles.switchLink} ${styles.switchLinkActive}`}>Projects</Link>
        </nav>

        <nav className={styles.nav} aria-label="Projects navigation">
          <NavLink to="/projects" end className={navClass}>All projects</NavLink>
          <NavLink to="/projects/work" className={navClass}>My Work</NavLink>
        </nav>

        <div className="user-actions">
          {user?.name ? <span className={styles.userName}>{user.name}</span> : null}
          <button
            type="button"
            className={styles.signOut}
            onClick={() => {
              signOut();
              navigate('/login', { replace: true });
            }}
          >
            Sign out
          </button>
        </div>
      </header>
      <main className={styles.main}>
        <Outlet />
      </main>
    </div>
  );
}
