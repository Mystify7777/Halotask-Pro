// The version token of a project's task list (P5a, R2; assignments added in P5b). Built from integers only, never from timestamps:
//   membershipRevision  Project.membershipRevision (bumped at the start of every membership transaction, so a member who
//                       leaves, and with them their assignee entries, changes the token)
//   taskCount, taskRevSum              how many task documents the project has, and the sum of their `rev`
//   assignmentCount, assignmentRevSum  the same for the project's assignment rows
// Documents are never hard-deleted (D12). Creating a document raises its count by one; every other committed change raises one
// document's `rev`, so the sum, by exactly one; nothing lowers either number. After k committed writes the five integers are
// therefore larger than after fewer writes in at least one coordinate, so two different committed states never share a token,
// with any interleaving and any number of server instances: each increment is applied atomically by the database, with no
// clock involved. The client compares tokens for EQUALITY only and never parses one.
//
// Order matters: the token is computed BEFORE the list is read and that pre-read value is returned. A write landing between
// the two makes the data newer than the token (one harmless extra refetch). The reverse order could pair old data with a
// newer token and miss the write.

/** The shape of this token. It changed from "1" (tasks only, P5a) when the assignment integers were added. */
export const TASK_VERSION_PREFIX = '2';

export type TaskVersionParts = {
  membershipRevision: number;
  taskCount: number;
  taskRevSum: number;
  assignmentCount: number;
  assignmentRevSum: number;
};

export const formatTaskVersion = ({ membershipRevision, taskCount, taskRevSum, assignmentCount, assignmentRevSum }: TaskVersionParts): string => {
  const parts = [membershipRevision, taskCount, taskRevSum, assignmentCount, assignmentRevSum];
  for (const n of parts) {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error('A version token is made of non-negative integers');
  }
  return `${TASK_VERSION_PREFIX}.${parts.join('.')}`;
};
