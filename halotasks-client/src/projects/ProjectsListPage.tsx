import { Link } from 'react-router-dom';
import { projectKeys } from './projectCache';
import { projectService } from './projectService';
import { CachedNotice, ReadProblem } from './ReadNotice';
import type { Project } from './types';
import { useProjectRead } from './useProjectRead';
import styles from './projects.module.css';

export default function ProjectsListPage() {
  const { state, reload } = useProjectRead<Project[]>({
    scope: 'feature',
    cacheKey: projectKeys.list,
    fetch: projectService.list,
  });

  const projects = state.kind === 'fresh' || state.kind === 'cached' ? state.data : null;
  const active = projects?.filter((p) => p.status !== 'archived') ?? [];
  const archived = projects?.filter((p) => p.status === 'archived') ?? [];

  return (
    <section>
      <h1>Projects</h1>
      <CachedNotice state={state} />
      <ReadProblem state={state} what="your projects" onRetry={reload} />
      {projects && projects.length === 0 ? <p>You aren't in any projects yet.</p> : null}
      {active.length > 0 ? (
        <ul className={styles.list} aria-label="Projects">
          {active.map((project) => (
            <li key={project.id}>
              <Link to={`/projects/${project.id}`} className={styles.card}>
                <strong>{project.name}</strong>
                <span className={styles.badge}>{project.role}</span>
                {project.description ? <div className={styles.meta}>{project.description}</div> : null}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {archived.length > 0 ? (
        <div className={styles.section}>
          <h2>Archived</h2>
          <ul className={styles.list} aria-label="Archived projects">
            {archived.map((project) => (
              <li key={project.id}>
                <Link to={`/projects/${project.id}`} className={styles.card}>
                  <strong>{project.name}</strong>
                  <span className={styles.badge}>archived</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
