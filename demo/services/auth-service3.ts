import { Atom, createFs } from 'atoms';
import { createHttpHandler, defineService } from 'atoms/app';
import { callService } from 'atoms/service';

const TTL_MS = 60 * 60 * 1000;
const USERS_SERVICE = 'users-service2';

class Session extends Atom<Session> {
  static readonly type = 'session';

  token = '';
  userId = '';
  username = '';
  roles: string[] = [];
  createdAt: Date = new Date();
  expiresAt: Date = new Date();
  revoked = false;
}

const store = createFs('/data');
const sessions = store.collection(Session);

type UserView = {
  id: string;
  username: string;
  roles: string[];
};

type ValidationResult = {
  valid: boolean;
  user: UserView | null;
  expiresAt: Date | null;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function readUserView(raw: unknown, fallbackUsername: string): UserView | null {
  const record = asRecord(raw);
  if (record === null) return null;
  if (record.valid === false) return null;

  const nested = asRecord(record.user);
  const source: Record<string, unknown> = nested ?? record;

  const id = typeof source.id === 'string' && source.id.length > 0
    ? source.id
    : typeof source.userId === 'string' && source.userId.length > 0
    ? source.userId
    : null;
  if (id === null) return null;

  const username =
    typeof source.username === 'string' && source.username.length > 0
      ? source.username
      : fallbackUsername;

  const roles = Array.isArray(source.roles)
    ? source.roles.filter((role): role is string => typeof role === 'string')
    : [];

  return { id, username, roles };
}

function sameRoles(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const a = [...left].sort();
  const b = [...right].sort();
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function readObject(
  value: unknown,
  allowed: readonly string[],
): Record<string, unknown> {
  const record = asRecord(value);
  if (record === null) throw new Error('Input must be a JSON object');
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw new Error(`Unknown field: ${key}`);
  }
  return record;
}

function readString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`'${key}' must be a non-empty string`);
  }
  return value;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function findSessionByToken(token: string): Promise<Session | null> {
  return await sessions.find({ where: (session) => session.token === token });
}

async function validateToken(token: string): Promise<ValidationResult> {
  const session = await findSessionByToken(token);
  if (session === null) return { valid: false, user: null, expiresAt: null };
  if (session.revoked) return { valid: false, user: null, expiresAt: null };
  if (session.expiresAt.getTime() <= Date.now()) {
    return { valid: false, user: null, expiresAt: null };
  }

  let raw: unknown = null;
  try {
    raw = await callService(USERS_SERVICE, 'getUser', { id: session.userId });
  } catch {
    raw = null;
  }

  const user = readUserView(raw, session.username);
  if (user === null) {
    // The user record is gone or unreadable: retire the session.
    await sessions.update(session.identity, { revoked: true });
    return { valid: false, user: null, expiresAt: null };
  }

  if (!sameRoles(session.roles, user.roles)) {
    await sessions.update(session.identity, { roles: user.roles });
  }

  return {
    valid: true,
    user: { id: user.id, username: user.username, roles: user.roles },
    expiresAt: session.expiresAt,
  };
}

const service = defineService({
  name: 'app',
  description:
    'Session-based auth: verifies credentials with users-service2, issues 1 hour session tokens, validates and revokes them.',
  methods: {
    login: {
      description:
        'Verify a username and password with users-service2 and create a new 1 hour session token.',
      schema: {
        type: 'object',
        properties: {
          username: { type: 'string', minLength: 1 },
          password: { type: 'string', minLength: 1 },
        },
        required: ['username', 'password'],
        additionalProperties: false,
      },
      input(value: unknown): { username: string; password: string } {
        const record = readObject(value, ['username', 'password']);
        return {
          username: readString(record, 'username'),
          password: readString(record, 'password'),
        };
      },
      async handle(
        _context: unknown,
        input: { username: string; password: string },
      ): Promise<{ token: string; user: UserView; expiresAt: Date }> {
        let raw: unknown = null;
        try {
          raw = await callService(USERS_SERVICE, 'verifyCredentials', {
            username: input.username,
            password: input.password,
          });
        } catch (error) {
          throw new Error(
            `Credential verification failed: ${messageOf(error)}`,
          );
        }

        const user = readUserView(raw, input.username);
        if (user === null) throw new Error('Invalid username or password');

        const now = new Date();
        const expiresAt = new Date(now.getTime() + TTL_MS);
        const token = crypto.randomUUID();

        const session = new Session();
        session.token = token;
        session.userId = user.id;
        session.username = user.username;
        session.roles = user.roles;
        session.createdAt = now;
        session.expiresAt = expiresAt;
        session.revoked = false;

        await sessions.save(session);

        return {
          token,
          user: { id: user.id, username: user.username, roles: user.roles },
          expiresAt,
        };
      },
    },

    validate: {
      description:
        'Check a session token and return the current user record from users-service2. Revokes the session when the user no longer exists.',
      schema: {
        type: 'object',
        properties: { token: { type: 'string', minLength: 1 } },
        required: ['token'],
        additionalProperties: false,
      },
      input(value: unknown): { token: string } {
        const record = readObject(value, ['token']);
        return { token: readString(record, 'token') };
      },
      async handle(
        _context: unknown,
        input: { token: string },
      ): Promise<ValidationResult> {
        return await validateToken(input.token);
      },
    },

    me: {
      description:
        'Return the identity behind a session token. Identical to validate.',
      schema: {
        type: 'object',
        properties: { token: { type: 'string', minLength: 1 } },
        required: ['token'],
        additionalProperties: false,
      },
      input(value: unknown): { token: string } {
        const record = readObject(value, ['token']);
        return { token: readString(record, 'token') };
      },
      async handle(
        _context: unknown,
        input: { token: string },
      ): Promise<ValidationResult> {
        return await validateToken(input.token);
      },
    },

    logout: {
      description: 'Revoke a single session by its token.',
      schema: {
        type: 'object',
        properties: { token: { type: 'string', minLength: 1 } },
        required: ['token'],
        additionalProperties: false,
      },
      input(value: unknown): { token: string } {
        const record = readObject(value, ['token']);
        return { token: readString(record, 'token') };
      },
      async handle(
        _context: unknown,
        input: { token: string },
      ): Promise<{ revoked: true }> {
        const session = await findSessionByToken(input.token);
        if (session === null) throw new Error('Session not found');
        if (!session.revoked) {
          await sessions.update(session.identity, { revoked: true });
        }
        return { revoked: true };
      },
    },

    logoutAll: {
      description:
        'Revoke every active session belonging to a user and report how many were revoked.',
      schema: {
        type: 'object',
        properties: { userId: { type: 'string', minLength: 1 } },
        required: ['userId'],
        additionalProperties: false,
      },
      input(value: unknown): { userId: string } {
        const record = readObject(value, ['userId']);
        return { userId: readString(record, 'userId') };
      },
      async handle(
        _context: unknown,
        input: { userId: string },
      ): Promise<{ revoked: number }> {
        const active = await sessions.list({
          where: (session) =>
            session.userId === input.userId && !session.revoked,
        });

        let revoked = 0;
        for (const session of active) {
          await sessions.update(session.identity, { revoked: true });
          revoked += 1;
        }
        return { revoked };
      },
    },

    sessions: {
      description:
        'List the active (non-revoked, unexpired) sessions for a user. Session tokens are never returned.',
      schema: {
        type: 'object',
        properties: { userId: { type: 'string', minLength: 1 } },
        required: ['userId'],
        additionalProperties: false,
      },
      input(value: unknown): { userId: string } {
        const record = readObject(value, ['userId']);
        return { userId: readString(record, 'userId') };
      },
      async handle(
        _context: unknown,
        input: { userId: string },
      ): Promise<{
        total: number;
        sessions: {
          userId: string;
          username: string;
          roles: string[];
          createdAt: Date;
          expiresAt: Date;
        }[];
      }> {
        const now = Date.now();
        const rows = await sessions.list({
          where: (session) =>
            session.userId === input.userId &&
            !session.revoked &&
            session.expiresAt.getTime() > now,
          orderBy: (session) => session.createdAt,
          order: 'desc',
        });

        return {
          total: rows.length,
          sessions: rows.map((session) => ({
            userId: session.userId,
            username: session.username,
            roles: session.roles.slice(),
            createdAt: session.createdAt,
            expiresAt: session.expiresAt,
          })),
        };
      },
    },
  },
});

const handler = createHttpHandler({ services: [service] });

Deno.serve({ port: 8000, hostname: '0.0.0.0' }, handler);
