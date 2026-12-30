import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import { inviteOp, revokeOp, type InviteDone } from './projectInvitationOps';
import type { Delivery, Invitation } from './types';
import { useInvitations } from './useInvitations';
import { useProjectWrite } from './useProjectWrite';
import { writePhaseText } from './writeText';
import styles from './projects.module.css';

type Props = {
  projectId: string;
  archived: boolean;
  /** The page cannot take a write now (it is sending something else, or re-reading the project). */
  disabled: boolean;
  /** Tells the page when this section is sending, so that the page's own controls wait (and the other way round). */
  onBusyChange: (busy: boolean) => void;
  /** The caller may no longer be the owner, or the project changed: the page re-reads the project and the members. */
  onReloadProject: () => void;
  onMembersChanged: () => void;
};

const DELIVERY_TEXT: Record<Delivery, string> = {
  sent: 'The e-mail was sent.',
  unknown: "We couldn't confirm delivery. The invitation exists; use Resend if they don't get it.",
  failed: 'The invitation was created, but the e-mail could not be sent. Try Resend.',
};
const dateText = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString();
};

/**
 * Inviting people, for the OWNER of an active project (P4c Patch C). Rendered only from a fresh owner answer; the server re-checks every
 * request. The pending list is read by useInvitations, which keeps no saved copy: the addresses are third parties', so they live in
 * this component's state and are gone with it (the section is also re-created for another project or another session). Delivery
 * lines are session-only: only the answer to a send says anything about the e-mail, and nothing remembers it.
 */
export default function InvitationsSection(props: Props) {
  const generation = useAuthStore((s) => s.sessionGeneration);
  return (
    <section className={styles.invitePanel} aria-labelledby="invitations-heading">
      <h2 id="invitations-heading" className={styles.panelTitle}>Invitations</h2>
      {props.archived ? (
        <p className={styles.notice} role="status">
          This project is archived. <Link to={`/projects/${props.projectId}`}>Unarchive it</Link> to invite people.
        </p>
      ) : (
        <InvitationsPanel key={`${props.projectId}:${generation}`} {...props} />
      )}
    </section>
  );
}

function InvitationsPanel({ projectId, disabled, onBusyChange, onReloadProject, onMembersChanged }: Props) {
  const list = useInvitations(projectId);
  const write = useProjectWrite();
  const [address, setAddress] = useState('');
  const [resend, setResend] = useState<Invitation | null>(null);
  const [notice, setNotice] = useState('');
  const [deliveries, setDeliveries] = useState<Record<string, Delivery>>({});
  const [unavailable, setUnavailable] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    onBusyChange(write.busy);
    return () => onBusyChange(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [write.busy]);
  useEffect(() => {
    if (resend) cancelRef.current?.focus(); // the safe choice has the focus
  }, [resend]);
  useEffect(() => {
    // The list says the caller is not the owner any more, the project is gone, or it was archived: the page re-reads and decides what to show.
    if (list.state.kind === 'not-owner' || list.state.kind === 'gone' || list.state.kind === 'archived') onReloadProject();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.state.kind]);

  const canWrite = list.state.kind === 'fresh' && write.online && !disabled;
  const locked = write.busy || !canWrite;

  const refused: NonNullable<Parameters<typeof inviteOp>[3]['onRefused']> = (failure) => {
    setResend(null);
    if (failure.kind === 'refused') {
      if (failure.reason === 'invitations-unavailable') setUnavailable(true);
      if (failure.reason === 'invalid' || failure.reason === 'unavailable' || failure.reason === 'invite-limit' || failure.reason === 'rate-limited' || failure.reason === 'invitations-unavailable') return;
      if (failure.reason === 'already-accepted') onMembersChanged();
      if (failure.reason === 'forbidden' || failure.reason === 'archived') onReloadProject();
    }
    if (failure.kind === 'gone') onReloadProject();
    list.reload();
  };

  const sent = (done: InviteDone) => {
    const { invitation } = done;
    setResend(null);
    setAddress('');
    setDeliveries((previous) => {
      const { [invitation.id]: _old, ...rest } = previous;
      return done.via === 'answer' ? { ...rest, [invitation.id]: done.delivery } : rest;
    });
    setNotice(
      done.via === 'answer'
        ? `Invitation for ${invitation.email} saved.`
        : `It looks like the invitation for ${invitation.email} was made. This is based on what the server shows now, because its reply was not seen; we can't say whether the e-mail was delivered, so use Resend if they don't get it.`,
    );
    list.reload();
  };

  const send = (raw: string) => {
    setNotice('');
    void write.run(inviteOp(projectId, raw, list.rows ?? [], { onDone: sent, onRefused: refused }));
  };
  const revoke = (invitation: Invitation) => {
    setNotice('');
    void write.run(revokeOp(projectId, invitation.id, {
      onDone: () => { setNotice(`The invitation for ${invitation.email} is no longer pending.`); list.reload(); },
      onRefused: refused,
    }));
  };

  const text = writePhaseText(write.phase, {
    sending: 'Working…',
    done: '',
    unresolved: {
      unread: "We couldn't confirm whether the invitation was made. Nothing is sent again automatically. ",
      differs: "We checked again and the pending list doesn't show it yet, but it may still arrive. Nothing is sent again automatically. ",
    },
  });
  const rows = list.rows;

  return (
    <>
      {!write.online ? <p className={styles.notice} role="status">You're offline. Project changes need a connection.</p> : null}
      {list.state.kind === 'error' ? (
        <div role="status">
          <p>
            {list.state.reason === 'offline'
              ? "You're offline. Pending invitations aren't saved on this device, so they can't be shown."
              : "Couldn't load the pending invitations."}
          </p>
          <button type="button" onClick={list.reload}>Try again</button>
        </div>
      ) : null}
      {list.state.kind === 'unavailable' ? <p role="status">Projects aren't available on this server.</p> : null}

      {unavailable ? (
        <p className={styles.notice} role="status">Inviting isn't set up on this server.</p>
      ) : (
        <form
          className={styles.inviteForm}
          onSubmit={(event) => {
            event.preventDefault();
            if (!locked && address.trim() !== '') send(address);
          }}
        >
          <label className={styles.field}>
            <span>Email address</span>
            <input
              type="text"
              inputMode="email"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={address}
              disabled={write.busy}
              onChange={(event) => setAddress(event.target.value)}
            />
          </label>
          <button type="submit" disabled={locked || address.trim() === ''}>Send invitation</button>
        </form>
      )}

      {rows ? (
        rows.length === 0 ? (
          <p className={styles.meta}>No pending invitations.</p>
        ) : (
          <ul className={styles.rowList} aria-label="Pending invitations">
            {rows.map((invitation) => {
              const isOpen = resend?.id === invitation.id;
              return (
                <li key={invitation.id} className={styles.inviteRow}>
                  <div className={styles.memberMain}>
                    <strong>{invitation.email}</strong>
                    {invitation.expired ? <span className={styles.roleTag}>Expired</span> : null}
                  </div>
                  <div className={styles.meta}>
                    Sent {dateText(invitation.sentAt)}
                    {invitation.expired ? ` · Expired ${dateText(invitation.expiresAt)}` : ` · Expires ${dateText(invitation.expiresAt)}`}
                  </div>
                  {deliveries[invitation.id] ? <div className={styles.meta}>{DELIVERY_TEXT[deliveries[invitation.id]]}</div> : null}
                  <div className={styles.rowButtons}>
                    <button type="button" className={styles.smallBtn} disabled={locked} onClick={() => setResend(invitation)}>Resend</button>
                    <button type="button" className={`${styles.smallBtn} ${styles.smallDanger}`} disabled={locked} onClick={() => revoke(invitation)}>Revoke</button>
                  </div>
                  {isOpen ? (
                    <div className={styles.confirmPanel} role="group" aria-label="Confirm resend" onKeyDown={(event) => { if (event.key === 'Escape' && !write.busy) setResend(null); }}>
                      <p>Send the invitation to {invitation.email} again? The previous link will stop working.</p>
                      <div className={styles.confirmButtons}>
                        <button type="button" disabled={locked} onClick={() => send(invitation.email)}>Send again</button>
                        <button type="button" ref={cancelRef} disabled={write.busy} onClick={() => setResend(null)}>Cancel</button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )
      ) : null}

      <p aria-live="polite" role="status">
        {text || notice}
        {write.phase.kind === 'unresolved' ? (
          <button type="button" onClick={() => void write.checkAgain()} disabled={write.phase.checking}>
            {write.phase.checking ? 'Checking…' : 'Check again'}
          </button>
        ) : null}
      </p>
    </>
  );
}
