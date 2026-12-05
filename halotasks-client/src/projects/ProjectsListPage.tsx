import { Link } from 'react-router-dom';
import NewProjectForm from './NewProjectForm';
import { projectKeys } from './projectCache';
import { projectService } from './projectService';
import { LIST_URL } from './projectUrls';
import { CachedNotice, ReadProblem } from './ReadNotice';
import type { Project } from './types';
import { useProjectRead } from './useProjectRead';
import styles from './projects.module.css';

export default function ProjectsListPage() {
  const { state, reload, fresh } = useProjectRead<Project[]>({
    scope: 'feature',
    routeUrl: LIST_URL,
    cacheKey: projectKeys.list,
    fetch: projectService.list,
  });

  const projects = state.kind === 'fresh' || state.kind === 'cached' ? state.data : null;
  // Creating is offered on what the SERVER last answered (never on a saved copy), and stays on screen while the list re-reads
  // after a create, so its confirmation is not lost to the loading state. `fresh` is that answer WITH the session it belongs to,
  // taken from the read's own session-tagged state: the form gets the list it is shown on and the session of that list together.
  const canCreate = fresh !== null && (state.kind === 'fresh' || state.kind === 'loading');
  const baseline = fresh ? { generation: fresh.generation, ids: fresh.data.map((project) => project.id) } : null;
  const active = projects?.filter((p) => p.status !== 'archived') ?? [];
  const archived = projects?.filter((p) => p.status === 'archived') ?? [];

  return (
    <section>
      <h1>Projects</h1>
      <CachedNotice state={state} />
      <ReadProblem state={state} what="your projects" onRetry={reload} />
      {canCreate && baseline ? <NewProjectForm baseline={baseline} onChanged={reload} /> : null}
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
