import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import InvitationsSection from './InvitationsSection';
import { demoteSavedProject, projectKeys } from './projectCache';
import { removeOp, transferOp } from './projectMemberOps';
import { projectService } from './projectService';
import { projectUrl } from './projectUrls';
import ProjectTabs from './ProjectTabs';
import TaskActions from './TaskActions';
import { CachedNotice, ReadProblem } from './ReadNotice';
import type { Project, ProjectMemberRow } from './types';
import { useProjectRead } from './useProjectRead';
import { useProjectWrite } from './useProjectWrite';
import { writePhaseText } from './writeText';
import styles from './projects.module.css';

type Pending = { kind: 'remove' | 'transfer'; member: ProjectMemberRow };

/**
 * The members of a project and, for its OWNER, removing a member and handing ownership over (P4c Patch B).
 *
 * The owner controls come only from what the SERVER answered about the project in this session (`fresh`), never from a saved copy
 * or a role remembered earlier. After a transfer that answer is dropped at once (`invalidate`): no owner control is rendered again
 * until a newer answer confirms the role. The server re-authorizes every request; this only decides what to offer. On an archived
 * project the controls stay visible but disabled, with the reason (the server refuses both while archived).
 */
export default function ProjectMembersPage() {
  const { projectId = '' } = useParams();
  const me = useAuthStore((s) => s.user?.id ?? null);
  const project = useProjectRead<Project>({
    scope: 'project',
    routeUrl: projectUrl(projectId),
    projectId,
    cacheKey: (account) => projectKeys.detail(account, projectId),
    fetch: () => projectService.get(projectId),
  });
  const members = useProjectRead<ProjectMemberRow[]>({
    scope: 'project',
    routeUrl: projectUrl(projectId, '/members'),
    projectId,
    cacheKey: (account) => projectKeys.members(account, projectId),
    fetch: () => projectService.members(projectId),
  });
  const write = useProjectWrite();
  const [pending, setPending] = useState<{ projectId: string; value: Pending } | null>(null);
  const [typed, setTyped] = useState('');
  const [lastDone, setLastDone] = useState('');
  const [inviting, setInviting] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const rows = members.state.kind === 'fresh' || members.state.kind === 'cached' ? members.state.data : null;
  const owner = project.fresh !== null && project.fresh.data.role === 'owner' && (project.state.kind === 'fresh' || project.state.kind === 'loading');
  const shown = owner ? project.fresh!.data : null;
  const archived = shown?.status === 'archived';
  const canWrite = project.state.kind === 'fresh' && members.state.kind === 'fresh';
  const locked = write.busy || inviting || !canWrite || !write.online || archived === true;
  // A confirmation belongs to the project it was opened for.
  const open = pending && pending.projectId === projectId ? pending.value : null;

  useEffect(() => {
    if (open) cancelRef.current?.focus(); // the safe choice has the focus
  }, [open]);

  const close = () => { setPending(null); setTyped(''); };
  const reloadBoth = () => { project.reload(); members.reload(); };

  const remove = (member: ProjectMemberRow) => {
    void write.run(removeOp(projectId, member.userId, {
      onDone: () => { setLastDone(`${member.name || 'The member'} was removed.`); close(); members.reload(); },
      onRefused: (failure) => { close(); if (!(failure.kind === 'refused' && (failure.reason === 'invalid' || failure.reason === 'unavailable'))) reloadBoth(); },
    }));
  };
  const transfer = (member: ProjectMemberRow) => {
    void write.run(transferOp(projectId, member.userId, {
      onDone: () => {
        setLastDone(`Ownership passed to ${member.name || 'the member'}. You are now a member.`);
        close();
        // The caller's own role changed: nothing that says "owner" is rendered again until the server confirms what it is now.
        project.invalidate();
        members.invalidate();
        void demoteSavedProject(useAuthStore.getState().user?.id ?? null, projectId);
      },
      onRefused: (failure) => { close(); if (!(failure.kind === 'refused' && (failure.reason === 'invalid' || failure.reason === 'unavailable'))) reloadBoth(); },
    }));
  };

  const text = writePhaseText(write.phase, { sending: 'Working…', done: lastDone });
  const typedMatches = open?.kind === 'transfer' && shown !== null && typed.trim() === shown.name;

  return (
    <section>
      <ProjectTabs projectId={projectId} />
      <h1>Members</h1>
      <CachedNotice state={members.state} />
      <ReadProblem state={members.state} what="the members" onRetry={members.reload} />
      {owner && !write.online ? <p className={styles.notice} role="status">You're offline. Project changes need a connection.</p> : null}
      {owner && archived ? <p className={styles.notice} role="status">This project is archived. <Link to={`/projects/${projectId}`}>Unarchive it</Link> to remove people or transfer ownership.</p> : null}
      {rows ? (
        <ul className={styles.rowList} aria-label="Members">
          {rows.map((member) => {
            const mine = member.userId === me;
            const actionable = owner && !mine && member.role === 'member';
            const isOpen = open?.member.userId === member.userId;
            const who = member.name || 'Member';
            const choose = (kind: Pending['kind']) => { setTyped(''); setPending({ projectId, value: { kind, member } }); };
            return (
              <li key={member.userId} className={styles.memberRow}>
                <div className={styles.memberMain}>
                  <strong>{who}</strong>
                  <span className={member.role === 'owner' ? `${styles.roleTag} ${styles.roleOwner}` : styles.roleTag}>{member.role}</span>
                </div>
                <span className={styles.memberMeta}>Joined {new Date(member.joinedAt).toLocaleDateString()}</span>
                {actionable ? (
                  <TaskActions
                    title={who}
                    locked={locked}
                    actions={[
                      { key: 'remove', label: 'Remove', ariaLabel: 'Remove', danger: true, onSelect: () => choose('remove') },
                      { key: 'transfer', label: 'Make owner…', ariaLabel: 'Make owner…', onSelect: () => choose('transfer') },
                    ]}
                  />
                ) : null}
                {isOpen && open?.kind === 'remove' ? (
                  <div className={`${styles.confirmPanel} ${styles.confirmDanger}`} role="group" aria-label="Confirm removal" onKeyDown={(event) => { if (event.key === 'Escape' && !write.busy) close(); }}>
                    <p>Remove {member.name || 'this member'} from “{shown?.name}”? They lose access at once. An owner can invite them again.</p>
                    <div className={styles.confirmButtons}>
                      <button type="button" className={styles.dangerBtn} disabled={locked} onClick={() => remove(member)}>Remove {member.name || 'member'}</button>
                      <button type="button" ref={cancelRef} disabled={write.busy} onClick={close}>Cancel</button>
                    </div>
                  </div>
                ) : null}
                {isOpen && open?.kind === 'transfer' && shown ? (
                  <div className={`${styles.confirmPanel} ${styles.confirmDanger}`} role="group" aria-label="Confirm ownership transfer" onKeyDown={(event) => { if (event.key === 'Escape' && !write.busy) close(); }}>
                    <p>
                      Make {member.name || 'this member'} the owner of “{shown.name}”? You will become a member, and only {member.name || 'they'} can give ownership back.
                    </p>
                    <label className={styles.field}>
                      <span>Type the project name to confirm</span>
                      <input value={typed} disabled={write.busy} autoComplete="off" onChange={(event) => setTyped(event.target.value)} />
                    </label>
                    <div className={styles.confirmButtons}>
                      <button type="button" className={styles.dangerBtn} disabled={locked || !typedMatches} onClick={() => transfer(member)}>Transfer ownership</button>
                      <button type="button" ref={cancelRef} disabled={write.busy} onClick={close}>Cancel</button>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {shown ? (
        <InvitationsSection
          projectId={projectId}
          archived={archived === true}
          disabled={write.busy || project.state.kind !== 'fresh'}
          onBusyChange={setInviting}
          onReloadProject={reloadBoth}
          onMembersChanged={members.reload}
        />
      ) : null}
      <p aria-live="polite" role="status">
        {text}
        {write.phase.kind === 'unresolved' ? (
          <button type="button" onClick={() => void write.checkAgain()} disabled={write.phase.checking}>
            {write.phase.checking ? 'Checking…' : 'Check again'}
          </button>
        ) : null}
      </p>
    </section>
  );
}
