import { Atom, createFs } from 'atoms';
import { createHttpHandler, defineService } from 'atoms/app';

/* ------------------------------------------------------------------ */
/* Domain model                                                        */
/* ------------------------------------------------------------------ */

class User extends Atom<User> {
  static readonly type = 'user';

  username = '';
  passwordHash = '';
  salt = '';
  roles: string[] = [];
  active = true;
  createdAt: Date = new Date();
  updatedAt: Date = new Date();
}

const store = createFs('/data');
const users = store.collection(User);

const ALLOWED_ROLES: string[] = ['user', 'admin'];

/* ------------------------------------------------------------------ */
/* Public projection                                                   */
/* ------------------------------------------------------------------ */

type PublicUser = {
  id: string;
  username: string;
  roles: string[];
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};

function toPublic(user: User): PublicUser {
  return {
    id: user.identity,
    username: user.username,
    roles: [...user.roles],
    active: user.active,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

/* ------------------------------------------------------------------ */
/* Validation helpers                                                  */
/* ------------------------------------------------------------------ */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertNoUnknownFields(
  value: Record<string, unknown>,
  allowed: readonly string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      const list = allowed.length > 0 ? allowed.join(', ') : '(none)';
      throw new Error(`Unknown field "${key}". Allowed fields: ${list}`);
    }
  }
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new Error(`"${field}" must be a string`);
  return value;
}

function requireUsername(value: unknown): string {
  const username = requireString(value, 'username').trim();
  if (username.length < 3 || username.length > 60) {
    throw new Error('"username" must be between 3 and 60 characters');
  }
  return username;
}

function requirePassword(value: unknown): string {
  const password = requireString(value, 'password');
  if (password.length < 6) {
    throw new Error('"password" must be at least 6 characters');
  }
  if (password.length > 200) {
    throw new Error('"password" must be at most 200 characters');
  }
  return password;
}

function requireId(value: unknown): string {
  const id = requireString(value, 'id').trim();
  if (id.length === 0) throw new Error('"id" must be a non-empty string');
  return id;
}

function requireRole(value: unknown): string {
  const role = requireString(value, 'role');
  if (!ALLOWED_ROLES.includes(role)) {
    throw new Error(
      `Unknown role "${role}". Allowed roles: ${ALLOWED_ROLES.join(', ')}`,
    );
  }
  return role;
}

function parseRoles(value: unknown): string[] {
  if (value === undefined) return ['user'];
  if (!Array.isArray(value)) {
    throw new Error('"roles" must be an array of strings');
  }
  const roles: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') {
      throw new Error('"roles" must be an array of strings');
    }
    if (!ALLOWED_ROLES.includes(entry)) {
      throw new Error(
        `Unknown role "${entry}". Allowed roles: ${ALLOWED_ROLES.join(', ')}`,
      );
    }
    if (!roles.includes(entry)) roles.push(entry);
  }
  if (roles.length === 0) roles.push('user');
  return roles;
}

/* ------------------------------------------------------------------ */
/* Input parsers                                                       */
/* ------------------------------------------------------------------ */

type CreateUserInput = { username: string; password: string; roles: string[] };
type VerifyCredentialsInput = { username: string; password: string };
type GetUserInput = { id: string };
type ListUsersInput = Record<string, never>;
type AssignRoleInput = { id: string; role: string };
type ChangePasswordInput = { id: string; password: string };
type DeleteUserInput = { id: string };

function parseCreateUser(value: unknown): CreateUserInput {
  if (!isPlainObject(value)) throw new Error('Input must be an object');
  assertNoUnknownFields(value, ['username', 'password', 'roles']);
  return {
    username: requireUsername(value.username),
    password: requirePassword(value.password),
    roles: parseRoles(value.roles),
  };
}

function parseVerifyCredentials(value: unknown): VerifyCredentialsInput {
  if (!isPlainObject(value)) throw new Error('Input must be an object');
  assertNoUnknownFields(value, ['username', 'password']);
  const username = requireString(value.username, 'username').trim();
  if (username.length === 0) {
    throw new Error('"username" must be a non-empty string');
  }
  const password = requireString(value.password, 'password');
  if (password.length === 0) {
    throw new Error('"password" must be a non-empty string');
  }
  return { username, password };
}

function parseGetUser(value: unknown): GetUserInput {
  if (!isPlainObject(value)) throw new Error('Input must be an object');
  assertNoUnknownFields(value, ['id']);
  return { id: requireId(value.id) };
}

function parseListUsers(value: unknown): ListUsersInput {
  if (value === undefined || value === null) return {};
  if (!isPlainObject(value)) throw new Error('Input must be an object');
  assertNoUnknownFields(value, []);
  return {};
}

function parseAssignRole(value: unknown): AssignRoleInput {
  if (!isPlainObject(value)) throw new Error('Input must be an object');
  assertNoUnknownFields(value, ['id', 'role']);
  return { id: requireId(value.id), role: requireRole(value.role) };
}

function parseChangePassword(value: unknown): ChangePasswordInput {
  if (!isPlainObject(value)) throw new Error('Input must be an object');
  assertNoUnknownFields(value, ['id', 'password']);
  return { id: requireId(value.id), password: requirePassword(value.password) };
}

function parseDeleteUser(value: unknown): DeleteUserInput {
  if (!isPlainObject(value)) throw new Error('Input must be an object');
  assertNoUnknownFields(value, ['id']);
  return { id: requireId(value.id) };
}

/* ------------------------------------------------------------------ */
/* Password hashing (demo only - see README)                           */
/* ------------------------------------------------------------------ */

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    out += BASE64_ALPHABET.charAt(b0 >> 2);
    out += BASE64_ALPHABET.charAt(((b0 & 0x03) << 4) | (b1 >> 4));
    out += i + 1 < bytes.length
      ? BASE64_ALPHABET.charAt(((b1 & 0x0f) << 2) | (b2 >> 6))
      : '=';
    out += i + 2 < bytes.length ? BASE64_ALPHABET.charAt(b2 & 0x3f) : '=';
  }
  return out;
}

function randomSalt(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return toBase64(bytes);
}

async function hashPassword(password: string, salt: string): Promise<string> {
  const payload = new TextEncoder().encode(`${salt}:${password}`);
  const digest = await crypto.subtle.digest('SHA-256', payload);
  return toBase64(new Uint8Array(digest));
}

function timingSafeEqual(a: string, b: string): boolean {
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < length; i += 1) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

// Used so unknown usernames still pay roughly the same hashing cost.
const DUMMY_SALT = 'AAAAAAAAAAAAAAAAAAAAAA==';
const DUMMY_HASH = 'ZHVtbXktaGFzaC1ub3QtYS1yZWFsLXBhc3N3b3JkLg==';

/* ------------------------------------------------------------------ */
/* Service                                                             */
/* ------------------------------------------------------------------ */

const service = defineService({
  name: 'app',
  description: 'Internal demo user management API.',
  methods: {
    createUser: {
      description: 'Create a user. Username is unique case-insensitively.',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['username', 'password'],
        properties: {
          username: { type: 'string', minLength: 3, maxLength: 60 },
          password: { type: 'string', minLength: 6 },
          roles: {
            type: 'array',
            items: { type: 'string', enum: ['user', 'admin'] },
          },
        },
      },
      input: parseCreateUser,
      handle: async (_context: unknown, input: CreateUserInput) => {
        const lower = input.username.toLowerCase();
        const existing = await users.find({
          where: (u) => u.username.toLowerCase() === lower,
        });
        if (existing) {
          throw new Error(`Username "${input.username}" is already taken`);
        }

        const salt = randomSalt();
        const passwordHash = await hashPassword(input.password, salt);
        const now = new Date();

        const user = new User();
        user.username = input.username;
        user.passwordHash = passwordHash;
        user.salt = salt;
        user.roles = input.roles;
        user.active = true;
        user.createdAt = now;
        user.updatedAt = now;

        const saved = await users.save(user);
        return toPublic(saved);
      },
    },

    verifyCredentials: {
      description:
        'Verify a username/password pair and return the public identity.',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['username', 'password'],
        properties: {
          username: { type: 'string', minLength: 1 },
          password: { type: 'string', minLength: 1 },
        },
      },
      input: parseVerifyCredentials,
      handle: async (_context: unknown, input: VerifyCredentialsInput) => {
        const lower = input.username.toLowerCase();
        const user = await users.find({
          where: (u) => u.username.toLowerCase() === lower,
        });

        if (!user) {
          const candidate = await hashPassword(input.password, DUMMY_SALT);
          void timingSafeEqual(candidate, DUMMY_HASH);
          throw new Error('Unknown user');
        }

        const candidate = await hashPassword(input.password, user.salt);
        if (!timingSafeEqual(candidate, user.passwordHash)) {
          throw new Error('Invalid password');
        }
        if (!user.active) {
          throw new Error('User is inactive');
        }

        return {
          user: {
            id: user.identity,
            username: user.username,
            roles: [...user.roles],
          },
          valid: true,
        };
      },
    },

    getUser: {
      description: 'Fetch a single public user by id.',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: { id: { type: 'string', minLength: 1 } },
      },
      input: parseGetUser,
      handle: async (_context: unknown, input: GetUserInput) => {
        const user = await users.getOrNull(input.id);
        if (!user) throw new Error(`User "${input.id}" not found`);
        return toPublic(user);
      },
    },

    listUsers: {
      description: 'List all public users sorted by username.',
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {},
      },
      input: parseListUsers,
      handle: async (_context: unknown, _input: ListUsersInput) => {
        const all = await users.list({});
        const sorted = all.slice().sort((a, b) => {
          const left = a.username.toLowerCase();
          const right = b.username.toLowerCase();
          if (left < right) return -1;
          if (left > right) return 1;
          return 0;
        });
        return sorted.map(toPublic);
      },
    },

    assignRole: {
      description: 'Add a role to a user. Idempotent.',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'role'],
        properties: {
          id: { type: 'string', minLength: 1 },
          role: { type: 'string', enum: ['user', 'admin'] },
        },
      },
      input: parseAssignRole,
      handle: async (_context: unknown, input: AssignRoleInput) => {
        const user = await users.getOrNull(input.id);
        if (!user) throw new Error(`User "${input.id}" not found`);
        if (!user.roles.includes(input.role)) {
          user.roles = [...user.roles, input.role];
          user.updatedAt = new Date();
          await users.save(user);
        }
        return toPublic(user);
      },
    },

    changePassword: {
      description: 'Replace a user password with a freshly salted hash.',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'password'],
        properties: {
          id: { type: 'string', minLength: 1 },
          password: { type: 'string', minLength: 6 },
        },
      },
      input: parseChangePassword,
      handle: async (_context: unknown, input: ChangePasswordInput) => {
        const user = await users.getOrNull(input.id);
        if (!user) throw new Error(`User "${input.id}" not found`);
        const salt = randomSalt();
        user.salt = salt;
        user.passwordHash = await hashPassword(input.password, salt);
        user.updatedAt = new Date();
        await users.save(user);
        return toPublic(user);
      },
    },

    deleteUser: {
      description: 'Delete a user by id.',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: { id: { type: 'string', minLength: 1 } },
      },
      input: parseDeleteUser,
      handle: async (_context: unknown, input: DeleteUserInput) => {
        const user = await users.getOrNull(input.id);
        if (!user) throw new Error(`User "${input.id}" not found`);
        await users.remove(input.id);
        return { deleted: true };
      },
    },
  },
});

const handler = createHttpHandler({ services: [service] });

Deno.serve({ port: 8000, hostname: '0.0.0.0' }, handler);
