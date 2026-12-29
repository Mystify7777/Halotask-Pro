import { NavLink } from 'react-router-dom';
import styles from './projects.module.css';

/**
 * The sections of ONE project, on each of its pages. `NavLink` marks the page you are on with aria-current="page"; Overview is
 * matched exactly so it is not "current" on Tasks, Members or Activity.
 */
export default function ProjectTabs({ projectId }: { projectId: string }) {
  const base = `/projects/${projectId}`;
  const tab = ({ isActive }: { isActive: boolean }) => (isActive ? `${styles.projectTab} ${styles.projectTabActive}` : styles.projectTab);
  return (
    <nav aria-label="Project sections" className={styles.projectTabs}>
      <NavLink to={base} end className={tab}>Overview</NavLink>
      <NavLink to={`${base}/tasks`} className={tab}>Tasks</NavLink>
      <NavLink to={`${base}/members`} className={tab}>Members</NavLink>
      <NavLink to={`${base}/activity`} className={tab}>Activity</NavLink>
    </nav>
  );
}
