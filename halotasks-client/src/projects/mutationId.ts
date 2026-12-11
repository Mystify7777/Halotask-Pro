import { useRef } from 'react';
import { useAuthStore } from '../store/authStore';
import { MUTATION_ID_PATTERN } from './taskWriteResponses';

/** A fresh mutation id: 32 random hex characters (inside the server's 8 to 64 of letters, digits, "-" and "_"). */
export function newMutationId(): string {
  const bytes = new Uint8Array(16);
  const webCrypto = (globalThis as { crypto?: Crypto }).crypto;
  if (webCrypto?.getRandomValues) webCrypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256); // very old browsers only
  const id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  if (!MUTATION_ID_PATTERN.test(id)) throw new Error('mutation id');
  return id;
}

/**
 * The mutation id of ONE intended change (P5d, Q4). The server turns a repeat of the same id and the same change into the first answer,
 * so a manual "Try again" after an unknown outcome is safe only if it sends the SAME id; and it refuses the same id for a different
 * change, so any other change must send a new one. Hence:
 *   - `idFor(key)` returns the id held for exactly this change (`key` names the account, the task, the kind and every value sent),
 *     and a new one for anything else;
 *   - `release()` forgets it once the change is settled (done, or refused: nothing was recorded) so the next change starts fresh.
 * Held in a ref (read in event handlers only) and tied to the session: another session never reuses it.
 */
export function useIntentId() {
  const held = useRef<{ key: string; id: string; generation: number } | null>(null);
  return {
    idFor(key: string): string {
      const generation = useAuthStore.getState().sessionGeneration;
      if (held.current && held.current.key === key && held.current.generation === generation) return held.current.id;
      held.current = { key, id: newMutationId(), generation };
      return held.current.id;
    },
    release() {
      held.current = null;
    },
  };
}
