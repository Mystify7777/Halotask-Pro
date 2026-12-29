import { Link, useParams } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import { projectKeys, saveProjectAnswer } from './projectCache';
import ActivityFeed from './ActivityFeed';
import LeaveProject from './LeaveProject';
import ProjectSettings from './ProjectSettings';
import { projectService } from './projectService';
import { ACTIVITY_RECENT_SIZE, projectUrl } from './projectUrls';
import ProjectTabs from './ProjectTabs';
import DangerZone from './DangerZone';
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
      <CachedNotice state={state} />
      <ReadProblem state={state} what="this project" onRetry={reload} />
      {project ? (
        <header className={styles.projectHead}>
          <h1>{project.name}</h1>
          <span className={styles.roleBadge}>
            <span className="visually-hidden">Your role: </span>
            {project.role}
          </span>
          {project.status === 'archived' ? <span className={styles.roleBadge}>archived</span> : null}
        </header>
      ) : null}
      {project?.description ? <p className={styles.projectIntro}>{project.description}</p> : null}
      <ProjectTabs projectId={projectId} />
      {project && fresh !== null && state.kind === 'fresh' ? (
        <section aria-label="Recent activity" className={styles.activityCard}>
          <div className={styles.sectionHead}>
            <h2>Recent activity</h2>
            <Link to={`/projects/${project.id}/activity`}>All activity</Link>
          </div>
          <ActivityFeed key={project.id} projectId={project.id} limit={ACTIVITY_RECENT_SIZE} recent />
        </section>
      ) : null}
      {owner && fresh ? (
        <ProjectSettings key={fresh.data.id} project={fresh.data} canWrite={state.kind === 'fresh'} onChanged={changed} onReload={reload} startOpen={false}>
          <LeaveProject key={`leave:${fresh.data.id}`} project={fresh.data} canWrite={state.kind === 'fresh'} onReload={reload} />
        </ProjectSettings>
      ) : member && fresh ? (
        <DangerZone>
          <LeaveProject key={`leave:${fresh.data.id}`} project={fresh.data} canWrite={state.kind === 'fresh'} onReload={reload} />
        </DangerZone>
      ) : null}
      {savedOwnerNote ? <p className={styles.notice} role="status">Changes aren't available while this is a saved copy.</p> : null}
    </section>
  );
}
