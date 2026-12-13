import { Link, useParams } from 'react-router-dom';
import ActivityFeed from './ActivityFeed';
import { ACTIVITY_PAGE_SIZE } from './projectUrls';

/** The full activity feed of a project (P6e). Reading only: nothing on this page changes anything. */
export default function ProjectActivityPage() {
  const { projectId = '' } = useParams();
  return (
    <section>
      <p><Link to={`/projects/${projectId}`}>← Project</Link></p>
      <h1>Activity</h1>
      <ActivityFeed key={projectId} projectId={projectId} limit={ACTIVITY_PAGE_SIZE} />
    </section>
  );
}
