import { useParams } from 'react-router-dom';
import ActivityFeed from './ActivityFeed';
import { ACTIVITY_PAGE_SIZE } from './projectUrls';
import ProjectTabs from './ProjectTabs';

/** The full activity feed of a project (P6e). Reading only: nothing on this page changes anything. */
export default function ProjectActivityPage() {
  const { projectId = '' } = useParams();
  return (
    <section>
      <ProjectTabs projectId={projectId} />
      <h1>Activity</h1>
      <ActivityFeed key={projectId} projectId={projectId} limit={ACTIVITY_PAGE_SIZE} />
    </section>
  );
}
