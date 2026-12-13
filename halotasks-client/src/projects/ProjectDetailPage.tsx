import { Link, useParams } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import { projectKeys, saveProjectAnswer } from './projectCache';
import ActivityFeed from './ActivityFeed';
import LeaveProject from './LeaveProject';
import ProjectSettings from './ProjectSettings';
import { projectService } from './projectService';
import { ACTIVITY_RECENT_SIZE, projectUrl } from './projectUrls';
import { CachedNotice, ReadProblem } from './ReadNotice';
import type { Project } from './types';
import { useProjectRead } from './useProjectRead';
import styles from './projects.module.css';

export default function ProjectDetailPage() {
  const { projectId = '' } = useParams();
  const { state, reload, fresh, adopt } = useProjectRead<Project>({
    scope: 'project',
    routeUrl: projectUrl(projectId),
    projectId,
    cacheKey: (account) => projectKeys.detail(account, projectId),
    fetch: () => projectService.get(projectId),
  });
  const project = state.kind === 'fresh' || state.kind === 'cached' ? state.data : null;
  // Owner controls come only from what the SERVER answered in this session (`fresh`), never from a saved copy or a role remembered
  // earlier. They stay on screen while the page re-reads (so a pending write or a message is not lost) but cannot send then.
  const owner = fresh !== null && fresh.data.role === 'owner' && (state.kind === 'fresh' || state.kind === 'loading');
  // Leaving is the member's counterpart, on the same rule (a fresh answer of this session), and also for an archived project.
  const member = fresh !== null && fresh.data.role === 'member' && (state.kind === 'fresh' || state.kind === 'loading');
  const savedOwnerNote = state.kind === 'cached' && state.data.role === 'owner';
  const changed = (next: Project) => {
    adopt(next);
    void saveProjectAnswer(useAuthStore.getState().user?.id ?? null, next);
  };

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
          <p><Link to={`/projects/${project.id}/tasks`}>Tasks</Link> · <Link to={`/projects/${project.id}/members`}>Members</Link> · <Link to={`/projects/${project.id}/activity`}>Activity</Link></p>
          {fresh !== null && state.kind === 'fresh' ? (
            <section aria-label="Recent activity">
              <h2>Recent activity</h2>
              <ActivityFeed key={project.id} projectId={project.id} limit={ACTIVITY_RECENT_SIZE} recent />
              <p><Link to={`/projects/${project.id}/activity`}>All activity</Link></p>
            </section>
          ) : null}
        </>
      ) : null}
      {owner && fresh ? <ProjectSettings key={fresh.data.id} project={fresh.data} canWrite={state.kind === 'fresh'} onChanged={changed} onReload={reload} /> : null}
      {(owner || member) && fresh ? <LeaveProject key={`leave:${fresh.data.id}`} project={fresh.data} canWrite={state.kind === 'fresh'} onReload={reload} /> : null}
      {savedOwnerNote ? <p className={styles.notice} role="status">Changes aren't available while this is a saved copy.</p> : null}
    </section>
  );
}
