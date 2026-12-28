import { useState } from 'react';
import { Link } from 'react-router-dom';
import NewProjectForm from './NewProjectForm';
import { projectKeys } from './projectCache';
import { formatProjectDate } from './projectDates';
import { projectService } from './projectService';
import { LIST_URL } from './projectUrls';
import { CachedNotice, ReadProblem } from './ReadNotice';
import type { Project } from './types';
import { useProjectRead } from './useProjectRead';
import styles from './projects.module.css';

function ProjectCard({ project, archived = false }: { project: Project; archived?: boolean }) {
  const updated = formatProjectDate(project.updatedAt);
  return (
    <Link to={`/projects/${project.id}`} className={`${styles.projectCard}${archived ? ` ${styles.projectCardArchived}` : ''}`}>
      <span className={styles.projectTop}>
        <strong className={styles.projectName}>{project.name}</strong>
        <span className={styles.roleBadge}>{archived ? 'archived' : project.role}</span>
      </span>
      {!archived && project.description ? <span className={styles.projectDescription}>{project.description}</span> : null}
      {updated ? (
        <span className={styles.projectMeta}>
          Updated <time dateTime={project.updatedAt}>{updated}</time>
        </span>
      ) : null}
      <span className={styles.chevron} aria-hidden="true">›</span>
    </Link>
  );
}

export default function ProjectsListPage() {
  const { state, reload, fresh } = useProjectRead<Project[]>({
    scope: 'feature',
    routeUrl: LIST_URL,
    cacheKey: projectKeys.list,
    fetch: projectService.list,
  });
  // null: the person has not chosen, so the fields are open only while there are no projects yet.
  const [choice, setChoice] = useState<boolean | null>(null);

  const projects = state.kind === 'fresh' || state.kind === 'cached' ? state.data : null;
  // Creating is offered on what the SERVER last answered (never on a saved copy), and stays on screen while the list re-reads
  // after a create, so its confirmation is not lost to the loading state. `fresh` is that answer WITH the session it belongs to,
  // taken from the read's own session-tagged state: the form gets the list it is shown on and the session of that list together.
  const canCreate = fresh !== null && (state.kind === 'fresh' || state.kind === 'loading');
  const baseline = fresh ? { generation: fresh.generation, ids: fresh.data.map((project) => project.id) } : null;
  const active = projects?.filter((p) => p.status !== 'archived') ?? [];
  const archived = projects?.filter((p) => p.status === 'archived') ?? [];
  const formOpen = choice ?? (projects !== null && projects.length === 0);
  const showForm = canCreate && baseline !== null;

  return (
    <section>
      <div className={styles.pageHead}>
        <h1>Projects</h1>
        {showForm ? (
          <button
            type="button"
            data-variant="primary"
            className={styles.primaryBtn}
            aria-expanded={formOpen}
            aria-controls="new-project-panel"
            onClick={() => setChoice(!formOpen)}
          >
            <span aria-hidden="true">+ </span>New project
          </button>
        ) : null}
      </div>
      <CachedNotice state={state} />
      <ReadProblem state={state} what="your projects" onRetry={reload} />
      {showForm ? <NewProjectForm baseline={baseline} onChanged={reload} open={formOpen} onCreated={() => setChoice(false)} /> : null}
      {projects && projects.length === 0 ? (
        <div className={styles.empty}>
          <p>You aren't in any projects yet.</p>
          <p className={styles.meta}>A project is a shared space for tasks, members and activity.</p>
        </div>
      ) : null}
      {active.length > 0 ? (
        <ul className={styles.projectList} aria-label="Projects">
          {active.map((project) => (
            <li key={project.id}>
              <ProjectCard project={project} />
            </li>
          ))}
        </ul>
      ) : null}
      {archived.length > 0 ? (
        <div className={styles.archivedSection}>
          <h2>Archived</h2>
          <ul className={styles.projectList} aria-label="Archived projects">
            {archived.map((project) => (
              <li key={project.id}>
                <ProjectCard project={project} archived />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
