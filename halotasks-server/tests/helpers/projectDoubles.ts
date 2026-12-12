// Strict in-memory doubles for Project, ProjectMember and User (Issue #70). They apply EXACTLY the filter and projection
// they are given (so a dropped condition changes what the code under test sees) and THROW on any filter key, operator,
// projection or option the project code is not meant to use. They cannot show MongoDB's own behaviour (unique indexes,
// casting, schema validation, concurrency): tests/projects.realmongo.test.ts is the gate for that.
//
// Transactions (P3): the session double rolls everything back when the work throws, and while one is open EVERY model call
// must carry its session (a forgotten `.session()` throws). It has no isolation and never conflicts: that two
// transactions really serialize is only shown by tests/projectInvitations.realmongo.test.ts.

export type Row = Record<string, any>;

export const store = {
  users: [] as Row[],
  projects: [] as Row[],
  members: [] as Row[],
  invites: [] as Row[],
  /** One entry per transaction attempt: its model calls in order, and how it ended. */
  transactions: [] as { ops: string[]; outcome: 'open' | 'committed' | 'aborted' }[],
  /** Every model call, in order: "Project.findById", ... */
  calls: [] as string[],
  fault: {
    memberCreate: false,
    memberRead: false,
    inviteConsume: false,
    /** Every write in the next transaction happens, then the commit fails. */
    commit: false,
    /** The deployment is a standalone mongod. */
    standalone: false,
    /** The next transaction hits a transient conflict at commit and is run again. */
    transientOnce: false,
  },
  hooks: {
    beforeProjectUpdate: null as null | (() => void),
    /** Runs after the route's own checks and before the transaction reads anything: "another request got there first". */
    beforeTransaction: null as null | (() => void),
  },
};

let sequence = 0;
export const nextId = () => (0xa00000 + ++sequence).toString(16).padStart(24, '0');

export function resetStore() {
  store.users.length = 0;
  store.projects.length = 0;
  store.members.length = 0;
  store.invites.length = 0;
  store.transactions.length = 0;
  active = null;
  store.calls.length = 0;
  store.fault.memberCreate = false;
  store.fault.memberRead = false;
  store.fault.inviteConsume = false;
  store.fault.commit = false;
  store.fault.standalone = false;
  store.fault.transientOnce = false;
  store.hooks.beforeProjectUpdate = null;
  store.hooks.beforeTransaction = null;
}

// -- The session double ----------------------------------------------------------------------------------------------

export type SessionDouble = { id: number; ended: boolean };
let active: { session: SessionDouble; ops: string[] } | null = null;
export const transactionOpen = () => active !== null;

/** Every model call goes through here: records it, and enforces that it uses the open transaction's session, or none. */
function record(name: string, session: unknown) {
  if (active) {
    if (session !== active.session) throw new Error(`${name} ran inside a transaction without its session`);
    active.ops.push(name);
  } else if (session !== undefined && session !== null) {
    throw new Error(`${name} used a session outside its transaction`);
  }
  store.calls.push(name);
}

/** Every write to an invitation holds the project lock, so one made outside a transaction is a bug. */
function recordInviteWrite(name: string, session: unknown) {
  if (!active) throw new Error(`${name} ran outside a transaction`);
  record(name, session);
}

const tables = () => [store.users, store.projects, store.members, store.invites];

/** Restores contents IN PLACE, so a test's reference to a row stays the row. */
function takeSnapshot() {
  const saved = tables().map((table) => table.map((row) => [row, { ...row }] as const));
  return () =>
    tables().forEach((table, i) => {
      table.length = 0;
      for (const [row, copy] of saved[i]) {
        for (const key of Object.keys(row)) delete row[key];
        Object.assign(row, copy);
        table.push(row);
      }
    });
}

let sessions = 0;
export const startSessionDouble = async () => {
  const session: SessionDouble = { id: (sessions += 1), ended: false };
  return {
    ...session,
    handle: session,
    async withTransaction(this: unknown, work: () => Promise<unknown>, options: Row) {
      if (options?.readConcern?.level !== 'snapshot' || options?.writeConcern?.w !== 'majority' || options?.readPreference !== 'primary') {
        throw new Error('unexpected transaction options');
      }
      if (active) throw new Error('nested transaction');
      store.hooks.beforeTransaction?.();
      for (;;) {
        const rollback = takeSnapshot();
        const log = { ops: [] as string[], outcome: 'open' as 'open' | 'committed' | 'aborted' };
        store.transactions.push(log);
        active = { session: this as SessionDouble, ops: log.ops };
        try {
          if (store.fault.standalone) {
            // As the DRIVER reports it: the transaction's first command is a write, so the server's code 20 is replaced by an
            // error with no code, and kept only as originalError (mongodb/lib/operations/execute_operation.js).
            const message = 'This MongoDB deployment does not support retryable writes. Please add retryWrites=false to your connection string.';
            throw Object.assign(new Error(message), {
              originalError: Object.assign(new Error('Transaction numbers are only allowed on a replica set member or mongos'), { code: 20 }),
            });
          }
          await work();
          if (store.fault.commit) throw new Error('commit failed');
          if (store.fault.transientOnce) {
            store.fault.transientOnce = false;
            rollback();
            log.outcome = 'aborted';
            continue;
          }
          log.outcome = 'committed';
          return;
        } catch (error) {
          rollback();
          log.outcome = 'aborted';
          throw error;
        } finally {
          active = null;
        }
      }
    },
    async endSession() {
      session.ended = true;
    },
  };
};


function matches(row: Row, filter: Row, allowed: string[]): boolean {
  return Object.entries(filter).every(([key, wanted]) => {
    // The outbox room condition (P6b): `outbox.<n>` exists or not, nothing else.
    if (/^outbox\.\d+$/.test(key)) {
      if (!allowed.includes('outbox')) throw new Error(`unexpected filter key ${key}`);
      if (JSON.stringify(wanted) !== '{"$exists":false}' && JSON.stringify(wanted) !== '{"$exists":true}') throw new Error('unexpected outbox condition');
      const present = (row.outbox ?? [])[Number(key.split('.')[1])] !== undefined;
      return (wanted as { $exists: boolean }).$exists === present;
    }
    if (!allowed.includes(key)) throw new Error(`unexpected filter key ${key}`);
    if (wanted !== null && typeof wanted === 'object') {
      const operators = Object.keys(wanted);
      if (operators.length === 1 && operators[0] === '$gt' && wanted.$gt instanceof Date) return row[key].getTime() > wanted.$gt.getTime();
      if (operators.length !== 1 || operators[0] !== '$in') throw new Error(`unexpected filter value for ${key}`);
      return (wanted.$in as unknown[]).map(String).includes(String(row[key]));
    }
    if (typeof wanted !== 'string') throw new Error(`unexpected filter value for ${key}`);
    return String(row[key]) === wanted;
  });
}

function query(run: (projection: string | null, order: Row | null, session: unknown, cap: number | null) => unknown) {
  let cap: number | null = null;
  let projection: string | null = null;
  let order: Row | null = null;
  let session: unknown;
  const chain = {
    session(value: unknown) {
      session = value;
      return chain;
    },
    select(fields: string) {
      projection = fields;
      return chain;
    },
    sort(spec: Row) {
      order = spec;
      return chain;
    },
    limit(n: number) {
      cap = n;
      return chain;
    },
    lean: async () => run(projection, order, session, cap),
    // countDocuments(...).session(s) is awaited directly.
    then(resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) {
      return Promise.resolve().then(() => run(projection, order, session, cap)).then(resolve, reject);
    },
  };
  return chain;
}

/** updateOne / updateMany: the allowed fields only, with validators, and the session checked. */
function applyUpdate(name: string, table: Row[], filter: Row, update: Row, options: Row, keys: string[], fields: string[], many: boolean) {
  record(name, options.session);
  if (options.runValidators !== true) throw new Error('unexpected update options');
  for (const op of Object.keys(update)) if (!['$set', '$unset'].includes(op)) throw new Error(`unexpected operator ${op}`);
  for (const key of [...Object.keys(update.$set ?? {}), ...Object.keys(update.$unset ?? {})]) {
    if (!fields.includes(key)) throw new Error(`unexpected update field ${key}`);
  }
  const hits = table.filter((row) => matches(row, filter, keys)).slice(0, many ? undefined : 1);
  for (const row of hits) {
    Object.assign(row, update.$set ?? {});
    for (const key of Object.keys(update.$unset ?? {})) delete row[key];
  }
  return { matchedCount: hits.length, modifiedCount: hits.length };
}

const project = (row: Row, fields: string | null): Row => {
  // `outbox` is select:false: only an explicit '+outbox' returns it (P6b).
  if (fields === '+outbox') return { ...row };
  if (fields === null) {
    const { outbox: _outbox, ...rest } = row;
    return rest;
  }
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

const PROJECT_FIELDS = ['name', 'description', 'createdBy', 'outbox'];
const MEMBER_KEYS = ['_id', 'projectId', 'userId', 'role', 'status'];
const MEMBER_CREATE = ['projectId', 'userId', 'role', 'status', 'joinedAt'];
const INVITE_KEYS = ['_id', 'projectId', 'email', 'status', 'tokenHash', 'expiresAt'];
const INVITE_LINK = ['tokenHash', 'invitedBy', 'issuedAt', 'expiresAt'];
const INVITE_FIELDS = [...INVITE_LINK, 'status', 'acceptedBy', 'acceptedAt', 'revokedAt'];

export const ProjectDouble = {
  create: async (input: Row) => {
    record('Project.create', undefined);
    for (const key of Object.keys(input)) if (!PROJECT_FIELDS.includes(key)) throw new Error(`unexpected create field ${key}`);
    const at = tick();
    const row: Row = { _id: nextId(), ...input, status: 'active', createdAt: at, updatedAt: at };
    store.projects.push(row);
    return { _id: row._id, toObject: () => ({ ...row }) };
  },
  findOne: (filter: Row) =>
    query((fields, _order, session) => {
      record('Project.findOne', session);
      const row = store.projects.find((p) => matches(p, filter, ['_id']));
      return row ? project(row, fields) : null;
    }),
  findById: (id: string) =>
    query((fields, _order, session) => {
      record('Project.findById', session);
      const row = store.projects.find((p) => p._id === id);
      return row ? project(row, fields) : null;
    }),
  find: (filter: Row) =>
    query((fields, order, session, cap) => {
      record('Project.find', session);
      return sorted(store.projects.filter((p) => matches(p, filter, ['_id', 'status', 'outbox'])), order)
        .slice(0, cap === null ? undefined : cap)
        .map((p) => project(p, fields));
    }),
  countDocuments: async (filter: Row) => {
    record('Project.countDocuments', undefined);
    return store.projects.filter((p) => matches(p, filter, ['_id', 'status', 'outbox'])).length;
  },
  findOneAndUpdate: (filter: Row, update: Row, options: Row) =>
    query((fields) => {
      // The membership lock: only inside a transaction, only the revision, and without touching updatedAt.
      if (update.$inc) {
        record('Project.lock', options.session);
        if (!options.session || options.timestamps !== false || options.returnDocument !== 'after') throw new Error('unexpected lock options');
        if (JSON.stringify(update) !== '{"$inc":{"membershipRevision":1}}') throw new Error('unexpected lock update');
        const locked = store.projects.find((p) => matches(p, filter, ['_id']));
        if (!locked) return null;
        locked.membershipRevision = (locked.membershipRevision ?? 0) + 1;
        return project(locked, fields);
      }
      // P6b: the project's outbox. A pull is the projector's removal; a push alone, with the session, is an event appended inside
      // a membership transaction. Neither touches updatedAt.
      if (update.$pull) {
        record('Project.pullOutbox', options.session);
        if (JSON.stringify(Object.keys(update)) !== '["$pull"]' || JSON.stringify(Object.keys(update.$pull)) !== '["outbox"]') throw new Error('unexpected $pull update');
        if (options.timestamps !== false) throw new Error('an outbox pull must not touch timestamps');
        if (JSON.stringify(Object.keys(filter)) !== '["_id"]') throw new Error('an outbox pull is addressed by _id only');
        const target = store.projects.find((p) => matches(p, filter, ['_id']));
        if (!target) return null;
        const wanted = update.$pull.outbox.eventId.$in as string[];
        target.outbox = (target.outbox ?? []).filter((event: Row) => !wanted.includes(event.eventId));
        return project(target, fields);
      }
      if (JSON.stringify(Object.keys(update)) === '["$push"]' && options.timestamps === false) {
        record('Project.appendEvent', options.session);
        if (!options.session || JSON.stringify(Object.keys(update.$push)) !== '["outbox"]') throw new Error('unexpected event append');
        const target = store.projects.find((p) => matches(p, filter, ['_id', 'outbox']));
        if (!target) return null;
        target.outbox = [...(target.outbox ?? []), update.$push.outbox];
        return project(target, fields);
      }
      record('Project.findOneAndUpdate', options.session);
      store.hooks.beforeProjectUpdate?.();
      if (options.returnDocument !== 'after' || options.runValidators !== true) throw new Error('unexpected update options');
      for (const op of Object.keys(update)) if (!['$set', '$unset', '$push'].includes(op)) throw new Error(`unexpected operator ${op}`);
      if (update.$push && JSON.stringify(Object.keys(update.$push)) !== '["outbox"]') throw new Error('unexpected $push');
      for (const key of [...Object.keys(update.$set ?? {}), ...Object.keys(update.$unset ?? {})]) {
        if (!['name', 'description', 'status', 'archivedAt'].includes(key)) throw new Error(`unexpected update field ${key}`);
      }
      const row = store.projects.find((p) => matches(p, filter, ['_id', 'status', 'outbox']));
      if (!row) return null;
      Object.assign(row, update.$set ?? {}, { updatedAt: tick() });
      for (const key of Object.keys(update.$unset ?? {})) delete row[key];
      if (update.$push?.outbox) row.outbox = [...(row.outbox ?? []), update.$push.outbox];
      return project(row, fields);
    }),
};

export const ProjectMemberDouble = {
  create: async (input: Row | Row[], options: Row = {}) => {
    record('ProjectMember.create', options.session);
    if (store.fault.memberCreate) throw new Error('member write failed');
    // With a session Mongoose takes an array.
    if (options.session && (!Array.isArray(input) || input.length !== 1)) throw new Error('create with a session needs an array');
    const doc = Array.isArray(input) ? input[0] : input;
    for (const key of Object.keys(doc)) if (!MEMBER_CREATE.includes(key)) throw new Error(`unexpected create field ${key}`);
    if (store.members.some((m) => String(m.projectId) === String(doc.projectId) && String(m.userId) === String(doc.userId))) {
      throw Object.assign(new Error('E11000 duplicate member'), { code: 11000 });
    }
    store.members.push({ _id: nextId(), joinedAt: tick(), ...doc });
    return {};
  },
  findOne: (filter: Row) =>
    query((fields, _order, session) => {
      record('ProjectMember.findOne', session);
      if (store.fault.memberRead) throw new Error('db down');
      const row = store.members.find((m) => matches(m, filter, MEMBER_KEYS));
      return row ? project(row, fields) : null;
    }),
  find: (filter: Row) =>
    query((fields, order, session) => {
      record('ProjectMember.find', session);
      return sorted(store.members.filter((m) => matches(m, filter, MEMBER_KEYS)), order).map((m) => project(m, fields));
    }),
  countDocuments: (filter: Row) =>
    query((_fields, _order, session) => {
      record('ProjectMember.countDocuments', session);
      return store.members.filter((m) => matches(m, filter, MEMBER_KEYS)).length;
    }),
  updateOne: async (filter: Row, update: Row, options: Row = {}) => {
    const result = applyUpdate('ProjectMember.updateOne', store.members, filter, update, options, MEMBER_KEYS, ['role', 'status', 'joinedAt', 'endedAt'], false);
    // The one-active-owner-per-project index, so an owner is demoted before another is promoted.
    const owners = store.members.filter((m) => m.role === 'owner' && m.status === 'active').map((m) => String(m.projectId));
    if (new Set(owners).size !== owners.length) throw Object.assign(new Error('E11000 duplicate owner'), { code: 11000 });
    return result;
  },
};

const pendingFor = (projectId: unknown, email: string) =>
  store.invites.find((i) => String(i.projectId) === String(projectId) && i.email === email && i.status === 'pending');

export const ProjectInviteDouble = {
  create: async (input: Row[], options: Row = {}) => {
    recordInviteWrite('ProjectInvite.create', options.session);
    // With a session Mongoose takes an array.
    if (!Array.isArray(input) || input.length !== 1) throw new Error('create with a session needs an array');
    const [doc] = input;
    for (const key of Object.keys(doc)) if (!['projectId', 'email', ...INVITE_LINK, 'status'].includes(key)) throw new Error(`unexpected create field ${key}`);
    if (pendingFor(doc.projectId, doc.email)) throw Object.assign(new Error('E11000 duplicate pending invite'), { code: 11000 });
    const row: Row = { _id: nextId(), ...doc };
    store.invites.push(row);
    return [{ toObject: () => ({ ...row }) }];
  },
  findOne: (filter: Row) =>
    query((fields, _order, session) => {
      record('ProjectInvite.findOne', session);
      const row = store.invites.find((i) => matches(i, filter, INVITE_KEYS));
      return row ? project(row, fields) : null;
    }),
  find: (filter: Row) =>
    query((fields, order, session) => {
      record('ProjectInvite.find', session);
      return sorted(store.invites.filter((i) => matches(i, filter, INVITE_KEYS)), order).map((i) => project(i, fields));
    }),
  countDocuments: (filter: Row) =>
    query((_fields, _order, session) => {
      record('ProjectInvite.countDocuments', session);
      return store.invites.filter((i) => matches(i, filter, INVITE_KEYS)).length;
    }),
  findOneAndUpdate: (filter: Row, update: Row, options: Row) =>
    query((fields) => {
      recordInviteWrite('ProjectInvite.findOneAndUpdate', options.session);
      if (options.returnDocument !== 'after' || options.runValidators !== true) throw new Error('unexpected update options');
      if (Object.keys(update).join() !== '$set' || Object.keys(update.$set).sort().join() !== [...INVITE_LINK].sort().join()) {
        throw new Error('unexpected rotation');
      }
      const row = store.invites.find((i) => matches(i, filter, INVITE_KEYS));
      if (!row) return null;
      Object.assign(row, update.$set);
      return project(row, fields);
    }),
  updateOne: async (filter: Row, update: Row, options: Row = {}) => {
    if (!active) throw new Error('ProjectInvite.updateOne ran outside a transaction');
    if (store.fault.inviteConsume && update.$set?.status === 'accepted') throw new Error('invite write failed');
    return applyUpdate('ProjectInvite.updateOne', store.invites, filter, update, options, INVITE_KEYS, INVITE_FIELDS, false);
  },
  updateMany: async (filter: Row, update: Row, options: Row = {}) => {
    if (!active) throw new Error('ProjectInvite.updateMany ran outside a transaction');
    return applyUpdate('ProjectInvite.updateMany', store.invites, filter, update, options, INVITE_KEYS, INVITE_FIELDS, true);
  },
};

export const UserDouble = {
  findById: (id: string) =>
    query((fields, _order, session) => {
      record('User.findById', session);
      if (!['tokenVersion', 'email', 'name'].includes(fields ?? '')) throw new Error(`unexpected projection ${fields}`);
      const row = store.users.find((u) => u._id === id);
      return row ? project(row, fields) : null;
    }),
  find: (filter: Row) =>
    query((fields, _order, session) => {
      record('User.find', session);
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

export function addInvite(target: Row, email: string, extra: Row = {}): Row {
  const at = new Date();
  const row: Row = {
    _id: nextId(),
    projectId: target._id,
    email,
    tokenHash: `unused-${nextId()}`,
    status: 'pending',
    invitedBy: target.createdBy,
    issuedAt: at,
    expiresAt: new Date(at.getTime() + 7 * 24 * 60 * 60 * 1000),
    ...extra,
  };
  store.invites.push(row);
  return row;
}
