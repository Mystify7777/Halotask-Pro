import { nextId, type Row } from './projectDoubles';

// Strict in-memory doubles for the ProjectTask (P5a) and TaskAssignment (P5b) models. Like helpers/projectDoubles.ts it applies EXACTLY the filter and
// update it is given (so a dropped condition, a missing `$inc` or a missing marker changes what the code under test sees) and
// THROWS on any key, operator, option or projection project code is not meant to use. It implements the operators the service
// needs: equality (null matches a missing field), $ne, $exists, $and, $or, $size, dotted and positional paths, $set, $unset,
// $push with $each/$slice, $inc.
//
// What they CANNOT show: the real unique indexes, Mongoose casting and validation, the models' own hooks, atomicity under real
// concurrency. tests/projectTasks.realmongo.test.ts (CI-gated) is the gate for those.

export const taskStore = {
  tasks: [] as Row[],
  /** Every model call, in order: "ProjectTask.aggregate", "ProjectTask.find", ... */
  calls: [] as string[],
  /** The clock for createdAt/updatedAt. Replace it with a constant to prove nothing depends on timestamps. */
  stamp: null as null | (() => Date),
  hooks: {
    /** Runs at the start of every findOneAndUpdate, before it matches: "another request got there first". */
    beforeWrite: null as null | ((filter: Row, update: Row) => void),
    /** Runs after a read (findOne) has answered, with the row it returned. */
    afterRead: null as null | (() => void),
    /** Runs right after the aggregate and before the list is read. */
    afterAggregate: null as null | (() => void),
  },
};

export const assignmentStore = {
  assignments: [] as Row[],
  /** Runs at the start of every assignment findOneAndUpdate, before it matches: "another request got there first". */
  beforeWrite: null as null | ((filter: Row, update: Row) => void),
};

export function resetTaskStore() {
  assignmentStore.assignments.length = 0;
  assignmentStore.beforeWrite = null;
  taskStore.tasks.length = 0;
  taskStore.calls.length = 0;
  taskStore.stamp = null;
  taskStore.hooks.beforeWrite = null;
  taskStore.hooks.afterRead = null;
  taskStore.hooks.afterAggregate = null;
}

let clock = Date.UTC(2026, 5, 1);
const now = () => (taskStore.stamp ? taskStore.stamp() : new Date((clock += 1000)));

const note = (name: string) => taskStore.calls.push(name);

// -- Matching ---------------------------------------------------------------------------------------------------------

const KEYS = ['_id', 'projectId', 'createdBy', 'createMutationId', 'status', 'deletedAt', 'dueDate', 'dueTime', 'title', 'description', 'priority', 'tags', 'appliedMutations', 'appliedMutations.id', '$and', '$or'];

const same = (a: unknown, b: unknown): boolean => {
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  return String(a) === String(b);
};

/** Reads a dotted path; arrays are flattened for named sub-paths and indexed for numeric ones. */
function valuesAt(row: Row, path: string): unknown[] {
  let current: unknown[] = [row];
  for (const part of path.split('.')) {
    current = current.flatMap((value) => {
      if (value == null) return [undefined];
      if (Array.isArray(value)) return /^\d+$/.test(part) ? [value[Number(part)]] : value.map((entry) => (entry as Row)[part]);
      return [(value as Row)[part]];
    });
  }
  return current;
}

function matchField(row: Row, key: string, wanted: unknown): boolean {
  const values = valuesAt(row, key);
  const missing = values.length === 0 || values.every((value) => value === undefined || value === null);
  if (wanted === null) return missing;
  if (wanted !== null && typeof wanted === 'object' && !(wanted instanceof Date) && !('_bsontype' in (wanted as object))) {
    const operators = Object.keys(wanted as Row);
    return operators.every((op) => {
      const operand = (wanted as Row)[op];
      if (op === '$ne') return operand === null ? !missing : !values.some((value) => value !== undefined && same(value, operand));
      if (op === '$not') return !matchField(row, key, operand);
      if (op === '$elemMatch') {
        const list = row[key];
        return Array.isArray(list) && list.some((entry) => Object.entries(operand as Row).every(([field, expected]) => same((entry as Row)[field], expected)));
      }
      if (op === '$in') return (operand as unknown[]).some((candidate) => values.some((value) => value !== undefined && value !== null && same(value, candidate)));
      if (op === '$exists') return operand ? values.some((value) => value !== undefined) : values.every((value) => value === undefined);
      if (op === '$size') return Array.isArray(valuesAtRaw(row, key)) && (valuesAtRaw(row, key) as unknown[]).length === operand;
      throw new Error(`unexpected operator ${op} on ${key}`);
    });
  }
  return values.some((value) => value !== undefined && value !== null && same(value, wanted));
}

const valuesAtRaw = (row: Row, key: string) => row[key];

export function matches(row: Row, filter: Row, keys: string[] = KEYS): boolean {
  return Object.entries(filter).every(([key, wanted]) => {
    if (!keys.includes(key) && !/^tags\.\d+$/.test(key)) throw new Error(`unexpected filter key ${key}`);
    if (key === '$and') return (wanted as Row[]).every((clause) => matches(row, clause, keys));
    if (key === '$or') return (wanted as Row[]).some((clause) => matches(row, clause, keys));
    return matchField(row, key, wanted);
  });
}

// -- Queries ----------------------------------------------------------------------------------------------------------

const present = (row: Row, withMarkers: boolean): Row => {
  const copy: Row = {};
  for (const [key, value] of Object.entries(row)) copy[key] = value instanceof Date ? new Date(value.getTime()) : Array.isArray(value) ? value.map((entry) => (entry && typeof entry === 'object' && !(entry instanceof Date) ? { ...entry } : entry)) : value;
  if (!withMarkers) delete copy.appliedMutations;
  return copy;
};

function chain(run: (state: { markers: boolean; order: Row | null; skip: number; limit: number | null }) => unknown) {
  const state = { markers: false, order: null as Row | null, skip: 0, limit: null as number | null };
  const self = {
    select(fields: string) {
      if (fields !== '+appliedMutations') throw new Error(`unexpected projection ${fields}`);
      state.markers = true;
      return self;
    },
    sort(order: Row) {
      state.order = order;
      return self;
    },
    skip(n: number) {
      state.skip = n;
      return self;
    },
    limit(n: number) {
      state.limit = n;
      return self;
    },
    lean: async () => run(state),
    then(resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) {
      return Promise.resolve().then(() => run(state)).then(resolve, reject);
    },
  };
  return self;
}

const sortRows = (rows: Row[], order: Row | null) =>
  order === null
    ? rows
    : [...rows].sort((a, b) => {
        for (const [key, direction] of Object.entries(order)) {
          const left = a[key] instanceof Date ? a[key].getTime() : String(a[key]);
          const right = b[key] instanceof Date ? b[key].getTime() : String(b[key]);
          if (left !== right) return (left < right ? -1 : 1) * (direction as number);
        }
        return 0;
      });

const CREATE_KEYS = ['_id', 'projectId', 'createdBy', 'createMutationId', 'createFp', 'title', 'description', 'priority', 'tags', 'dueDate', 'dueTime', 'status', 'rev'];

export const ProjectTaskDouble = {
  create: async (input: Row) => {
    note('ProjectTask.create');
    for (const key of Object.keys(input)) if (!CREATE_KEYS.includes(key)) throw new Error(`unexpected create field ${key}`);
    if (input.dueTime !== undefined && input.dueDate === undefined) throw new Error('dueTime requires a dueDate');
    if (taskStore.tasks.some((t) => same(t.projectId, input.projectId) && same(t.createdBy, input.createdBy) && t.createMutationId === input.createMutationId)) {
      throw Object.assign(new Error('E11000 duplicate create mutation'), { code: 11000 });
    }
    const at = now();
    const row: Row = { description: '', priority: 'medium', tags: [], status: 'open', rev: 0, ...input, _id: String(input._id ?? nextId()), createdAt: at, updatedAt: at };
    taskStore.tasks.push(row);
    return { toObject: () => present(row, false) };
  },

  findOne: (filter: Row) =>
    chain(({ markers }) => {
      note('ProjectTask.findOne');
      const row = taskStore.tasks.find((t) => matches(t, filter));
      const answer = row ? present(row, markers) : null;
      taskStore.hooks.afterRead?.();
      return answer;
    }),

  find: (filter: Row) =>
    chain(({ order, skip, limit }) => {
      note('ProjectTask.find');
      const rows = sortRows(taskStore.tasks.filter((t) => matches(t, filter)), order).slice(skip, limit === null ? undefined : skip + limit);
      return rows.map((row) => present(row, false));
    }),

  countDocuments: (filter: Row) =>
    chain(() => {
      note('ProjectTask.countDocuments');
      return taskStore.tasks.filter((t) => matches(t, filter)).length;
    }),

  aggregate: async (pipeline: Row[]) => {
    note('ProjectTask.aggregate');
    const expected = ['$match', '$group'];
    if (pipeline.length !== 2 || pipeline.some((stage, i) => Object.keys(stage).join() !== expected[i])) throw new Error('unexpected pipeline');
    const group = pipeline[1].$group;
    if (JSON.stringify(group) !== '{"_id":null,"count":{"$sum":1},"revSum":{"$sum":"$rev"}}') throw new Error('unexpected $group');
    const rows = taskStore.tasks.filter((t) => matches(t, pipeline[0].$match));
    const answer = rows.length === 0 ? [] : [{ _id: null, count: rows.length, revSum: rows.reduce((sum, t) => sum + (t.rev ?? 0), 0) }];
    taskStore.hooks.afterAggregate?.();
    return answer;
  },

  findOneAndUpdate: (filter: Row, update: Row, options: Row) =>
    chain(() => {
      note('ProjectTask.findOneAndUpdate');
      if (options.returnDocument !== 'after' || options.runValidators !== true) throw new Error('unexpected update options');
      for (const op of Object.keys(update)) if (!['$set', '$unset', '$push', '$inc'].includes(op)) throw new Error(`unexpected operator ${op}`);
      for (const key of [...Object.keys(update.$set ?? {}), ...Object.keys(update.$unset ?? {})]) {
        if (!['title', 'description', 'priority', 'tags', 'dueDate', 'dueTime', 'status', 'closedAt', 'closedBy', 'deletedAt', 'deletedBy'].includes(key)) {
          throw new Error(`unexpected update field ${key}`);
        }
      }
      if (update.$inc && JSON.stringify(update.$inc) !== '{"rev":1}') throw new Error('unexpected $inc');
      if (update.$push && Object.keys(update.$push).join() !== 'appliedMutations') throw new Error('unexpected $push');
      taskStore.hooks.beforeWrite?.(filter, update);
      const row = taskStore.tasks.find((t) => matches(t, filter));
      if (!row) return null;
      Object.assign(row, update.$set ?? {});
      for (const key of Object.keys(update.$unset ?? {})) delete row[key];
      if (update.$push) {
        const { $each, $slice } = update.$push.appliedMutations as { $each: Row[]; $slice: number };
        row.appliedMutations = [...(row.appliedMutations ?? []), ...$each].slice($slice);
      }
      if (update.$inc) row.rev = (row.rev ?? 0) + 1;
      row.updatedAt = now();
      return present(row, false);
    }),
};

/** Adds a task straight to the store (a fixture), bypassing create. Returns the stored row. */
export function addTask(projectId: string, createdBy: string, extra: Row = {}): Row {
  const at = now();
  const row: Row = {
    _id: nextId(),
    projectId,
    createdBy,
    createMutationId: `fixture-${nextId()}`,
    createFp: 'fixture',
    title: 'Task',
    description: '',
    priority: 'medium',
    tags: [],
    status: 'open',
    rev: 0,
    createdAt: at,
    updatedAt: at,
    ...extra,
  };
  taskStore.tasks.push(row);
  return row;
}


// -- TaskAssignment (P5b) ---------------------------------------------------------------------------------------------

const ASSIGNMENT_KEYS = ['_id', 'projectId', 'taskId', 'userId', 'status', 'removedAt'];
const ASSIGNMENT_CREATE_KEYS = ['_id', 'projectId', 'taskId', 'userId', 'assignedBy', 'status', 'rev'];
const ASSIGNMENT_SET_KEYS = ['status', 'doneAt', 'removedAt', 'assignedBy'];

export const TaskAssignmentDouble = {
  create: async (input: Row) => {
    note('TaskAssignment.create');
    for (const key of Object.keys(input)) if (!ASSIGNMENT_CREATE_KEYS.includes(key)) throw new Error(`unexpected create field ${key}`);
    // the unique (taskId, userId) index
    if (assignmentStore.assignments.some((a) => same(a.taskId, input.taskId) && same(a.userId, input.userId))) {
      throw Object.assign(new Error('E11000 duplicate assignment'), { code: 11000 });
    }
    const at = now();
    const row: Row = { status: 'todo', rev: 0, ...input, _id: String(input._id ?? nextId()), createdAt: at, updatedAt: at };
    assignmentStore.assignments.push(row);
    return { toObject: () => ({ ...row }) };
  },

  findOne: (filter: Row) =>
    chain(() => {
      note('TaskAssignment.findOne');
      const row = assignmentStore.assignments.find((a) => matches(a, filter, ASSIGNMENT_KEYS));
      return row ? { ...row } : null;
    }),

  find: (filter: Row) =>
    chain(({ order }) => {
      note('TaskAssignment.find');
      return sortRows(assignmentStore.assignments.filter((a) => matches(a, filter, ASSIGNMENT_KEYS)), order).map((row) => ({ ...row }));
    }),

  aggregate: async (pipeline: Row[]) => {
    note('TaskAssignment.aggregate');
    const expected = ['$match', '$group'];
    if (pipeline.length !== 2 || pipeline.some((stage, i) => Object.keys(stage).join() !== expected[i])) throw new Error('unexpected pipeline');
    if (JSON.stringify(pipeline[1].$group) !== '{"_id":null,"count":{"$sum":1},"revSum":{"$sum":"$rev"}}') throw new Error('unexpected $group');
    const rows = assignmentStore.assignments.filter((a) => matches(a, pipeline[0].$match, ASSIGNMENT_KEYS));
    taskStore.hooks.afterAggregate?.();
    return rows.length === 0 ? [] : [{ _id: null, count: rows.length, revSum: rows.reduce((sum, a) => sum + (a.rev ?? 0), 0) }];
  },

  findOneAndUpdate: (filter: Row, update: Row, options: Row) =>
    chain(() => {
      note('TaskAssignment.findOneAndUpdate');
      if (options.returnDocument !== 'after' || options.runValidators !== true) throw new Error('unexpected update options');
      for (const op of Object.keys(update)) if (!['$set', '$unset', '$inc'].includes(op)) throw new Error(`unexpected operator ${op}`);
      for (const key of [...Object.keys(update.$set ?? {}), ...Object.keys(update.$unset ?? {})]) {
        if (!ASSIGNMENT_SET_KEYS.includes(key)) throw new Error(`unexpected update field ${key}`);
      }
      if (JSON.stringify(update.$inc) !== '{"rev":1}') throw new Error('every assignment write must carry $inc rev');
      assignmentStore.beforeWrite?.(filter, update);
      const row = assignmentStore.assignments.find((a) => matches(a, filter, ASSIGNMENT_KEYS));
      if (!row) return null;
      Object.assign(row, update.$set ?? {});
      for (const key of Object.keys(update.$unset ?? {})) delete row[key];
      row.rev = (row.rev ?? 0) + 1;
      row.updatedAt = now();
      return { ...row };
    }),
};

/** Adds an assignment straight to the store (a fixture). Returns the stored row. */
export function addAssignment(projectId: string, taskId: string, userId: string, extra: Row = {}): Row {
  const at = now();
  const row: Row = { _id: nextId(), projectId, taskId, userId, assignedBy: userId, status: 'todo', rev: 0, createdAt: at, updatedAt: at, ...extra };
  assignmentStore.assignments.push(row);
  return row;
}
