// The version token of a project's task list (P5a, R2). Built from integers only, never from timestamps:
//   membershipRevision  Project.membershipRevision (bumped at the start of every membership transaction)
//   count               how many task documents the project has (creates raise it; nothing ever lowers it: D12)
//   revSum              the sum of `rev` over those documents (every committed change raises one `rev` by exactly 1)
// After k committed writes the pair (count, revSum) is larger than after fewer writes in at least one coordinate, so two
// different committed states never share a token, with any interleaving and any number of server instances: each
// increment is applied atomically by the database, with no clock involved. The client compares tokens for EQUALITY only.
//
// Order matters: the token is computed BEFORE the list is read and that pre-read value is returned. A write landing between
// the two makes the data newer than the token (one harmless extra refetch). The reverse order could pair old data with a
// newer token and miss the write.

/** The shape of this token. P5b (assignments) adds two integers and changes the prefix. */
export const TASK_VERSION_PREFIX = '1';

export type TaskVersionParts = { membershipRevision: number; count: number; revSum: number };

export const formatTaskVersion = ({ membershipRevision, count, revSum }: TaskVersionParts): string => {
  for (const n of [membershipRevision, count, revSum]) {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error('A version token is made of non-negative integers');
  }
  return `${TASK_VERSION_PREFIX}.${membershipRevision}.${count}.${revSum}`;
};
