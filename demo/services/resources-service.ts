import { Atom, createFs } from 'atoms';
import { createHttpHandler, defineService } from 'atoms/app';
import { callService } from 'atoms/service';

class Resource extends Atom<Resource> {
  static readonly type = 'resource';

  name = '';
  ownerId = '';
  ownerName = '';
  visibility: 'private' | 'shared' = 'private';
  createdAt: Date = new Date();
}

const store = createFs('/data');
const resources = store.collection(Resource);

type Visibility = 'private' | 'shared';

type SessionUser = {
  id: string;
  username: string;
  roles: string[];
};

type ResourceDto = {
  id: string;
  name: string;
  ownerId: string;
  ownerName: string;
  visibility: Visibility;
  createdAt: Date;
};

function toDto(resource: Resource): ResourceDto {
  return {
    id: resource.identity,
    name: resource.name,
    ownerId: resource.ownerId,
    ownerName: resource.ownerName,
    visibility: resource.visibility === 'shared' ? 'shared' : 'private',
    createdAt: resource.createdAt,
  };
}

function isAdmin(user: SessionUser): boolean {
  return user.roles.includes('admin');
}

async function authenticate(token: string): Promise<SessionUser> {
  let raw: unknown;
  try {
    raw = await callService('auth-service3', 'validate', { token });
  } catch {
    throw new Error('unauthorized: auth service unavailable');
  }

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('unauthorized: malformed auth response');
  }

  const session = raw as Record<string, unknown>;
  if (session.valid !== true) {
    throw new Error('unauthorized: invalid or expired token');
  }

  const rawUser = session.user;
  if (
    typeof rawUser !== 'object' || rawUser === null || Array.isArray(rawUser)
  ) {
    throw new Error('unauthorized: auth response is missing a user');
  }

  const user = rawUser as Record<string, unknown>;
  if (typeof user.id !== 'string' || user.id.length === 0) {
    throw new Error('unauthorized: auth response is missing user.id');
  }
  if (typeof user.username !== 'string') {
    throw new Error('unauthorized: auth response is missing user.username');
  }

  const roles: string[] = Array.isArray(user.roles)
    ? (user.roles as unknown[]).filter((role): role is string =>
      typeof role === 'string'
    )
    : [];

  return { id: user.id, username: user.username, roles };
}

function assertPlainObject(
  value: unknown,
  label: string,
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function assertNoUnknownFields(
  record: Record<string, unknown>,
  allowed: string[],
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new Error(`Unknown field: ${key}`);
    }
  }
}

function assertToken(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('token must be a non-empty string');
  }
  return value;
}

type TokenInput = { token: string };

function inputToken(value: unknown): TokenInput {
  const record = assertPlainObject(value, 'input');
  assertNoUnknownFields(record, ['token']);
  return { token: assertToken(record.token) };
}

type CreateInput = { token: string; name: string; visibility: Visibility };

function inputCreate(value: unknown): CreateInput {
  const record = assertPlainObject(value, 'input');
  assertNoUnknownFields(record, ['token', 'name', 'visibility']);

  const token = assertToken(record.token);

  const rawName = record.name;
  if (typeof rawName !== 'string') {
    throw new Error('name must be a string');
  }
  const name = rawName.trim();
  if (name.length === 0) {
    throw new Error('name must not be empty');
  }
  if (name.length > 200) {
    throw new Error('name must be at most 200 characters');
  }

  let visibility: Visibility = 'private';
  const rawVisibility = record.visibility;
  if (rawVisibility !== undefined) {
    if (rawVisibility !== 'private' && rawVisibility !== 'shared') {
      throw new Error("visibility must be 'private' or 'shared'");
    }
    visibility = rawVisibility;
  }

  return { token, name, visibility };
}

type DeleteInput = { token: string; id: string };

function inputDelete(value: unknown): DeleteInput {
  const record = assertPlainObject(value, 'input');
  assertNoUnknownFields(record, ['token', 'id']);

  const token = assertToken(record.token);
  const rawId = record.id;
  if (typeof rawId !== 'string' || rawId.length === 0) {
    throw new Error('id must be a non-empty string');
  }

  return { token, id: rawId };
}

const service = defineService({
  name: 'app',
  description:
    'Resource registry that trusts auth-service3 for identity and enforces owner/admin access.',
  methods: {
    listResources: {
      description:
        'List resources visible to the authenticated user. Admins see everything; other users see their own resources plus shared ones.',
      schema: {
        type: 'object',
        properties: {
          token: {
            type: 'string',
            description: 'Auth token validated by auth-service3',
          },
        },
        required: ['token'],
        additionalProperties: false,
      },
      input: inputToken,
      handle: async (_context: unknown, input: TokenInput) => {
        const user = await authenticate(input.token);
        const admin = isAdmin(user);

        const items = await resources.list({
          where: (resource: Resource) =>
            admin || resource.ownerId === user.id ||
            resource.visibility === 'shared',
          orderBy: (resource: Resource) => resource.createdAt,
          order: 'desc',
        });

        return { user, items: items.map(toDto) };
      },
    },

    createResource: {
      description:
        'Create a resource owned by the authenticated user. visibility defaults to private.',
      schema: {
        type: 'object',
        properties: {
          token: {
            type: 'string',
            description: 'Auth token validated by auth-service3',
          },
          name: {
            type: 'string',
            description: 'Resource name (1-200 characters)',
          },
          visibility: {
            type: 'string',
            enum: ['private', 'shared'],
            description: "Defaults to 'private'",
          },
        },
        required: ['token', 'name'],
        additionalProperties: false,
      },
      input: inputCreate,
      handle: async (_context: unknown, input: CreateInput) => {
        const user = await authenticate(input.token);

        const resource = new Resource();
        resource.name = input.name;
        resource.ownerId = user.id;
        resource.ownerName = user.username;
        resource.visibility = input.visibility;
        resource.createdAt = new Date();

        const saved = await resources.save(resource);
        return toDto(saved);
      },
    },

    deleteResource: {
      description:
        'Delete a resource by identity. Admins may delete any resource; other users may delete only their own.',
      schema: {
        type: 'object',
        properties: {
          token: {
            type: 'string',
            description: 'Auth token validated by auth-service3',
          },
          id: { type: 'string', description: 'Resource identity' },
        },
        required: ['token', 'id'],
        additionalProperties: false,
      },
      input: inputDelete,
      handle: async (_context: unknown, input: DeleteInput) => {
        const user = await authenticate(input.token);

        const resource = await resources.getOrNull(input.id);
        if (!resource) {
          throw new Error(`Resource not found: ${input.id}`);
        }

        if (!isAdmin(user) && resource.ownerId !== user.id) {
          throw new Error('forbidden: you may only delete your own resources');
        }

        await resources.remove(resource.identity);
        return { deleted: true };
      },
    },

    myResources: {
      description: 'List only the resources owned by the authenticated user.',
      schema: {
        type: 'object',
        properties: {
          token: {
            type: 'string',
            description: 'Auth token validated by auth-service3',
          },
        },
        required: ['token'],
        additionalProperties: false,
      },
      input: inputToken,
      handle: async (_context: unknown, input: TokenInput) => {
        const user = await authenticate(input.token);

        const items = await resources.list({
          where: (resource: Resource) => resource.ownerId === user.id,
          orderBy: (resource: Resource) => resource.createdAt,
          order: 'desc',
        });

        return items.map(toDto);
      },
    },
  },
});

const handler = createHttpHandler({ services: [service] });

Deno.serve({ port: 8000, hostname: '0.0.0.0' }, handler);
