// Strict in-memory doubles for Project, ProjectMember and User (Issue #70). They apply EXACTLY the filter and projection
// they are given (so a dropped condition changes what the code under test sees) and THROW on any filter key, operator,
// projection or option the project code is not meant to use. They cannot show MongoDB's own behaviour (unique indexes,
// casting, schema validation, concurrency): tests/projects.realmongo.test.ts is the gate for that.

export type Row = Record<string, any>;

export const store = {
  users: [] as Row[],
  projects: [] as Row[],
  members: [] as Row[],
  /** Every model call, in order: "Project.findById", ... */
  calls: [] as string[],
  fault: { memberCreate: false, memberRead: false },
  hooks: { beforeProjectUpdate: null as null | (() => void) },
};

let sequence = 0;
export const nextId = () => (0xa00000 + ++sequence).toString(16).padStart(24, '0');

export function resetStore() {
  store.users.length = 0;
  store.projects.length = 0;
  store.members.length = 0;
  store.calls.length = 0;
  store.fault.memberCreate = false;
  store.fault.memberRead = false;
  store.hooks.beforeProjectUpdate = null;
}

function matches(row: Row, filter: Row, allowed: string[]): boolean {
  return Object.entries(filter).every(([key, wanted]) => {
    if (!allowed.includes(key)) throw new Error(`unexpected filter key ${key}`);
    if (wanted !== null && typeof wanted === 'object') {
      const operators = Object.keys(wanted);
      if (operators.length !== 1 || operators[0] !== '$in') throw new Error(`unexpected filter value for ${key}`);
      return (wanted.$in as unknown[]).map(String).includes(String(row[key]));
    }
    if (typeof wanted !== 'string') throw new Error(`unexpected filter value for ${key}`);
    return String(row[key]) === wanted;
  });
}

function query(run: (projection: string | null, order: Row | null) => unknown) {
  let projection: string | null = null;
  let order: Row | null = null;
  const chain = {
    select(fields: string) {
      projection = fields;
      return chain;
    },
    sort(spec: Row) {
      order = spec;
      return chain;
    },
    lean: async () => run(projection, order),
  };
  return chain;
}

const project = (row: Row, fields: string | null): Row => {
  if (fields === null) return { ...row };
  const out: Row = { _id: row._id };
  for (const field of fields.split(' ')) if (field in row) out[field] = row[field];
  return out;
};

const sorted = (rows: Row[], order: Row | null) =>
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

let clock = Date.UTC(2026, 0, 1);
const tick = () => new Date((clock += 1000));

const PROJECT_FIELDS = ['name', 'description', 'createdBy'];
const MEMBER_KEYS = ['projectId', 'userId', 'role', 'status'];

export const ProjectDouble = {
  create: async (input: Row) => {
    store.calls.push('Project.create');
    for (const key of Object.keys(input)) if (!PROJECT_FIELDS.includes(key)) throw new Error(`unexpected create field ${key}`);
    const at = tick();
    const row: Row = { _id: nextId(), ...input, status: 'active', createdAt: at, updatedAt: at };
    store.projects.push(row);
    return { _id: row._id, toObject: () => ({ ...row }) };
  },
  findById: (id: string) =>
    query((fields) => {
      store.calls.push('Project.findById');
      const row = store.projects.find((p) => p._id === id);
      return row ? project(row, fields) : null;
    }),
  find: (filter: Row) =>
    query((fields, order) => {
      store.calls.push('Project.find');
      return sorted(store.projects.filter((p) => matches(p, filter, ['_id', 'status'])), order).map((p) => project(p, fields));
    }),
  countDocuments: async (filter: Row) => {
    store.calls.push('Project.countDocuments');
    return store.projects.filter((p) => matches(p, filter, ['_id', 'status'])).length;
  },
  findOneAndUpdate: (filter: Row, update: Row, options: Row) =>
    query((fields) => {
      store.calls.push('Project.findOneAndUpdate');
      store.hooks.beforeProjectUpdate?.();
      if (options.returnDocument !== 'after' || options.runValidators !== true) throw new Error('unexpected update options');
      for (const op of Object.keys(update)) if (!['$set', '$unset'].includes(op)) throw new Error(`unexpected operator ${op}`);
      for (const key of [...Object.keys(update.$set ?? {}), ...Object.keys(update.$unset ?? {})]) {
        if (!['name', 'description', 'status', 'archivedAt'].includes(key)) throw new Error(`unexpected update field ${key}`);
      }
      const row = store.projects.find((p) => matches(p, filter, ['_id', 'status']));
      if (!row) return null;
      Object.assign(row, update.$set ?? {}, { updatedAt: tick() });
      for (const key of Object.keys(update.$unset ?? {})) delete row[key];
      return project(row, fields);
    }),
};

export const ProjectMemberDouble = {
  create: async (input: Row) => {
    store.calls.push('ProjectMember.create');
    if (store.fault.memberCreate) throw new Error('member write failed');
    for (const key of Object.keys(input)) if (!MEMBER_KEYS.includes(key)) throw new Error(`unexpected create field ${key}`);
    store.members.push({ _id: nextId(), ...input, joinedAt: tick() });
    return {};
  },
  findOne: (filter: Row) =>
    query((fields) => {
      store.calls.push('ProjectMember.findOne');
      if (store.fault.memberRead) throw new Error('db down');
      const row = store.members.find((m) => matches(m, filter, MEMBER_KEYS));
      return row ? project(row, fields) : null;
    }),
  find: (filter: Row) =>
    query((fields, order) => {
      store.calls.push('ProjectMember.find');
      return sorted(store.members.filter((m) => matches(m, filter, MEMBER_KEYS)), order).map((m) => project(m, fields));
    }),
};

export const UserDouble = {
  findById: (id: string) =>
    query((fields) => {
      store.calls.push('User.findById');
      if (fields !== 'tokenVersion') throw new Error(`unexpected projection ${fields}`);
      const row = store.users.find((u) => u._id === id);
      return row ? project(row, fields) : null;
    }),
  find: (filter: Row) =>
    query((fields) => {
      store.calls.push('User.find');
      if (fields !== 'name') throw new Error(`unexpected projection ${fields}`);
      return store.users.filter((u) => matches(u, filter, ['_id'])).map((u) => project(u, fields));
    }),
};

export function addUser(name: string): Row {
  const id = nextId();
  const user = { _id: id, name, email: `${name.toLowerCase()}-${id.slice(-4)}@private.test`, passwordHash: 'secret-hash', tokenVersion: 0 };
  store.users.push(user);
  return user;
}

export function addProject(owner: Row, extra: Row = {}): Row {
  const at = tick();
  const row: Row = { _id: nextId(), name: 'Apollo', status: 'active', createdBy: owner._id, createdAt: at, updatedAt: at, ...extra };
  if (row.status === 'archived') row.archivedAt ??= at;
  store.projects.push(row);
  addMember(row, owner, 'owner');
  return row;
}

export function addMember(target: Row, user: Row, role: 'owner' | 'member', status: 'active' | 'left' | 'removed' = 'active'): Row {
  const row = { _id: nextId(), projectId: target._id, userId: user._id, role, status, joinedAt: tick() };
  store.members.push(row);
  return row;
}
