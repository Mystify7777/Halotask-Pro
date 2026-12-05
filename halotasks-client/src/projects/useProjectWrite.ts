import { useRef, useState } from 'react';
import { captureSession, isSameSession, type BoundSession } from '../services/api';
import { useAuthStore } from '../store/authStore';
import type { WriteFailure } from './projectResponses';
import { useOnline } from './useOnline';

/**
 * The one way a project WRITE is run (Team/Projects P4c). Online only (D6): nothing is queued, stored or retried later.
 *
 * Rules every write gets from here, so no screen re-implements them:
 *  - BOUND to the session that clicked: the request carries that session (nothing is sent if the account changed first) and the
 *    re-read below is bound too. An answer for another session is neither shown nor acted on.
 *  - ONE request at a time per hook (a per-request lock, taken under a session and released only by its own request; a lock taken
 *    under another session is not a lock). A second click while sending, or while the outcome is unresolved, sends nothing.
 *  - Never retried automatically. An answer that is neither a pinned success nor a pinned refusal is UNRESOLVED: the same session
 *    re-reads (`verify`). The write is judged by what the re-read shows:
 *        effect visible          -> done (evidence from the re-read, reported as done)
 *        project gone            -> gone
 *        effect not visible      -> `idempotent` ops (the server repeats them harmlessly) are offered again as "not applied";
 *                                   others stay closed and explicitly unresolved: a request that was lost may still land
 *        re-read failed          -> explicitly unresolved, closed, with Check again
 *  - Its state is tagged with the session generation: another session's state is never rendered, not even for one frame.
 */
export type WriteResult<V> = { kind: 'done'; value: V } | WriteFailure;
export type Verdict<V> = { kind: 'applied'; value: V } | { kind: 'not-applied' } | { kind: 'gone' };

export type WriteOp<V> = {
  send: (session: BoundSession) => Promise<{ status: number; data: unknown }>;
  /** Reads the answer. `done` only for the pinned success shape; every unknown answer is `unresolved`. */
  interpret: (answer: { status: number; data: unknown } | { error: unknown }) => WriteResult<V>;
  /** After an unresolved answer: asks the server, bound to `session`, whether the wanted effect is visible. Throws when it cannot read. */
  verify: (session: BoundSession) => Promise<Verdict<V>>;
  /** True when repeating the request is harmless by the server's own design (archive, unarchive, rename to the same value). */
  idempotent: boolean;
  /** Called once, only while the session that asked is still the current one. */
  onDone: (value: V) => void;
  /** Called for any pinned refusal, `gone` or `feature-off`, with the same session condition (typically: re-read the project). */
  onRefused?: (failure: Exclude<WriteFailure, { kind: 'unresolved' }>) => void;
};

export type WritePhase =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'done' }
  | { kind: 'refused'; reason: 'forbidden' | 'archived' | 'invalid'; message: string }
  | { kind: 'gone' }
  | { kind: 'feature-off' }
  /** A re-read shows the effect is not there, and the op is idempotent: trying again is safe. */
  | { kind: 'not-applied' }
  /** Nobody can say whether it happened. The controls stay closed. `seen`: the re-read could not run, or ran and shows a different state. */
  | { kind: 'unresolved'; checking: boolean; seen: 'unread' | 'differs' };

type Stored = { generation: number; phase: WritePhase };

export function useProjectWrite(): { phase: WritePhase; busy: boolean; online: boolean; run: <V>(op: WriteOp<V>) => Promise<void>; checkAgain: () => Promise<void> } {
  const online = useOnline();
  const sessionNow = useAuthStore((s) => s.sessionGeneration);
  const [stored, setStored] = useState<Stored>({ generation: sessionNow, phase: { kind: 'idle' } });
  const phase: WritePhase = stored.generation === sessionNow ? stored.phase : { kind: 'idle' };
  const setPhase = (next: WritePhase) => setStored({ generation: useAuthStore.getState().sessionGeneration, phase: next });

  const lock = useRef<{ id: symbol; generation: number; op: WriteOp<any> } | null>(null);
  const holding = () => lock.current !== null && lock.current.generation === useAuthStore.getState().sessionGeneration;
  const busy = phase.kind === 'sending' || phase.kind === 'unresolved';

  const reconcile = async (session: BoundSession, mine: symbol, op: WriteOp<any>) => {
    const stillMine = () => lock.current?.id === mine && isSameSession(session, captureSession());
    let verdict: Verdict<unknown>;
    try {
      verdict = await op.verify(session);
    } catch {
      if (stillMine()) setPhase({ kind: 'unresolved', checking: false, seen: 'unread' });
      return;
    }
    if (!stillMine()) return;
    if (verdict.kind === 'applied') {
      lock.current = null;
      setPhase({ kind: 'done' });
      op.onDone(verdict.value);
    } else if (verdict.kind === 'gone') {
      lock.current = null;
      setPhase({ kind: 'gone' });
      op.onRefused?.({ kind: 'gone' });
    } else if (op.idempotent) {
      lock.current = null;
      setPhase({ kind: 'not-applied' });
    } else {
      setPhase({ kind: 'unresolved', checking: false, seen: 'differs' });
    }
  };

  const run = async <V,>(op: WriteOp<V>) => {
    if (!online || holding()) return;
    const session = captureSession();
    if (!session) return;
    const mine = Symbol('write');
    lock.current = { id: mine, generation: useAuthStore.getState().sessionGeneration, op };
    const stillMine = () => lock.current?.id === mine && isSameSession(session, captureSession());
    setPhase({ kind: 'sending' });

    let result: WriteResult<V>;
    try {
      result = op.interpret(await op.send(session));
    } catch (error) {
      result = op.interpret({ error });
    }
    if (!stillMine()) return; // an answer for an earlier session is neither shown nor acted on

    if (result.kind === 'done') {
      lock.current = null;
      setPhase({ kind: 'done' });
      op.onDone(result.value);
    } else if (result.kind === 'unresolved') {
      setPhase({ kind: 'unresolved', checking: true, seen: 'unread' });
      await reconcile(session, mine, op);
    } else {
      lock.current = null; // a pinned refusal: proven, nothing was changed
      setPhase(result.kind === 'refused' ? { kind: 'refused', reason: result.reason, message: result.message } : { kind: result.kind });
      op.onRefused?.(result);
    }
  };

  const checkAgain = async () => {
    const session = captureSession();
    const held = lock.current;
    if (!session || !held || !holding() || phase.kind !== 'unresolved' || phase.checking) return;
    setPhase({ ...phase, checking: true });
    await reconcile(session, held.id, held.op);
  };

  return { phase, busy, online, run, checkAgain };
}
