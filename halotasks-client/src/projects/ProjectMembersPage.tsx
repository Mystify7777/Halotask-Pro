import { Link, useParams } from 'react-router-dom';
import { projectKeys } from './projectCache';
import { projectService } from './projectService';
import { projectUrl } from './projectUrls';
import { CachedNotice, ReadProblem } from './ReadNotice';
import type { ProjectMemberRow } from './types';
import { useProjectRead } from './useProjectRead';
import styles from './projects.module.css';

export default function ProjectMembersPage() {
  const { projectId = '' } = useParams();
  const { state, reload } = useProjectRead<ProjectMemberRow[]>({
    scope: 'project',
    routeUrl: projectUrl(projectId, '/members'),
    projectId,
    cacheKey: (account) => projectKeys.members(account, projectId),
    fetch: () => projectService.members(projectId),
  });
  const members = state.kind === 'fresh' || state.kind === 'cached' ? state.data : null;

  return (
    <section>
      <p><Link to={`/projects/${projectId}`}>← Project</Link></p>
      <h1>Members</h1>
      <CachedNotice state={state} />
      <ReadProblem state={state} what="the members" onRetry={reload} />
      {members ? (
        <ul className={styles.list} aria-label="Members">
          {members.map((member) => (
            <li key={member.userId} className={styles.card}>
              <strong>{member.name || 'Member'}</strong>
              <span className={styles.badge}>{member.role}</span>
              <div className={styles.meta}>Joined {new Date(member.joinedAt).toLocaleDateString()}</div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
