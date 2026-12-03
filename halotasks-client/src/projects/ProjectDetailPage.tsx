import { Link, useParams } from 'react-router-dom';
import { projectKeys } from './projectCache';
import { projectService } from './projectService';
import { CachedNotice, ReadProblem } from './ReadNotice';
import type { Project } from './types';
import { useProjectRead } from './useProjectRead';
import styles from './projects.module.css';

export default function ProjectDetailPage() {
  const { projectId = '' } = useParams();
  const { state, reload } = useProjectRead<Project>({
    scope: 'project',
    projectId,
    cacheKey: (account) => projectKeys.detail(account, projectId),
    fetch: () => projectService.get(projectId),
  });
  const project = state.kind === 'fresh' || state.kind === 'cached' ? state.data : null;

  return (
    <section>
      <p><Link to="/projects">← All projects</Link></p>
      <CachedNotice state={state} />
      <ReadProblem state={state} what="this project" onRetry={reload} />
      {project ? (
        <>
          <h1>
            {project.name}
            {project.status === 'archived' ? <span className={styles.badge}>archived</span> : null}
          </h1>
          {project.description ? <p>{project.description}</p> : null}
          <p className={styles.meta}>Your role: {project.role}</p>
          <p><Link to={`/projects/${project.id}/members`}>Members</Link></p>
        </>
      ) : null}
    </section>
  );
}
