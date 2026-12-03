import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import styles from './projects.module.css';

/**
 * The frame of every /projects page. A layout of its own (Q3): the dashboard's status line says changes are saved and sync
 * later, which is false for projects, whose offline copy is read only.
 */
export default function ProjectLayout() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const clearAuth = useAuthStore((s) => s.clearAuth);

  return (
    <div className={styles.shell}>
      <header className={styles.header}>
        <nav className={styles.nav} aria-label="Projects navigation">
          <Link to="/dashboard" className={styles.navLink}>← Tasks</Link>
          <NavLink to="/projects" end className={({ isActive }) => `${styles.navLink} ${isActive ? styles.navLinkActive : ''}`}>Projects</NavLink>
        </nav>
        {user?.name ? <span className={styles.meta}>{user.name}</span> : null}
        <button
          type="button"
          onClick={() => {
            clearAuth();
            navigate('/login', { replace: true });
          }}
        >
          Sign out
        </button>
      </header>
      <main className={styles.main}>
        <Outlet />
      </main>
    </div>
  );
}
