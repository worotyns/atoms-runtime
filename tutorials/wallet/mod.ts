import { Atom, createFs } from 'atoms';
import { createHttpHandler, defineService } from 'atoms/app';

/**
 * tutorial-wallet
 *
 * Multi-wallet API built on native atoms:
 *  - Wallet : mutable aggregate (owner, currency, balanceCents).
 *  - Entry  : immutable, append-only ledger fact (one per money movement).
 *
 * Money is always an integer number of cents. Wallet references use the atoms
 * identity of the Wallet atom; there is no second id.
 */

type EntryKind = 'deposit' | 'withdraw' | 'transfer_in' | 'transfer_out';

class Wallet extends Atom<Wallet> {
  static readonly type = 'wallet';
  owner = '';
  currency = 'PLN';
  balanceCents = 0;
  createdAt: Date = new Date();
  updatedAt: Date = new Date();
}

class Entry extends Atom<Entry> {
  static readonly type = 'entry';
  walletId = '';
  kind: EntryKind = 'deposit';
  amountCents = 0;
  memo = '';
  createdAt: Date = new Date();
}

const store = createFs('/data');
const wallets = store.collection(Wallet);
const ledger = store.collection(Entry);

const CURRENCY_RE = /^[A-Z]{3}$/;
const DEFAULT_CURRENCY = 'PLN';
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

// ---------------------------------------------------------------------------
// inline validation helpers (no shared module, no external deps)
// ---------------------------------------------------------------------------

function asRecord(
  value: unknown,
  allowed: readonly string[],
): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('input must be a JSON object');
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new Error(`unknown field: ${key}`);
    }
  }
  return record;
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value;
}

function asOptionalString(
  value: unknown,
  field: string,
  fallback: string,
): string {
  if (value === undefined) return fallback;
  if (typeof value !== 'string') {
    throw new Error(`${field} must be a string`);
  }
  return value;
}

function asOptionalOwner(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return asNonEmptyString(value, 'owner');
}

function asCurrency(value: unknown): string {
  if (value === undefined) return DEFAULT_CURRENCY;
  if (typeof value !== 'string') {
    throw new Error('currency must be a string');
  }
  const currency = value.trim().toUpperCase();
  if (!CURRENCY_RE.test(currency)) {
    throw new Error('currency must be a 3-letter ISO code');
  }
  return currency;
}

function asPositiveCents(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${field} must be a positive integer number of cents`);
  }
  return value;
}

function asLimit(value: unknown): number {
  if (value === undefined) return DEFAULT_LIMIT;
  if (
    typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 ||
    value > MAX_LIMIT
  ) {
    throw new Error(`limit must be an integer between 1 and ${MAX_LIMIT}`);
  }
  return value;
}

function asOffset(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('offset must be a non-negative integer');
  }
  return value;
}

// ---------------------------------------------------------------------------
// views (plain JSON shapes returned to callers)
// ---------------------------------------------------------------------------

function walletView(wallet: Wallet) {
  return {
    identity: wallet.identity,
    walletId: wallet.identity,
    owner: wallet.owner,
    currency: wallet.currency,
    balanceCents: wallet.balanceCents,
    createdAt: wallet.createdAt,
    updatedAt: wallet.updatedAt,
  };
}

function entryView(entry: Entry) {
  return {
    identity: entry.identity,
    walletId: entry.walletId,
    kind: entry.kind,
    amountCents: entry.amountCents,
    memo: entry.memo,
    createdAt: entry.createdAt,
  };
}

// ---------------------------------------------------------------------------
// domain helpers
// ---------------------------------------------------------------------------

async function requireWallet(walletId: string): Promise<Wallet> {
  const wallet = await wallets.getOrNull(walletId);
  if (!wallet) {
    throw new Error(`wallet not found: ${walletId}`);
  }
  return wallet;
}

async function requireWalletBy(value: unknown, field: string): Promise<Wallet> {
  const walletId = asNonEmptyString(value, field);
  return await requireWallet(walletId);
}

function newEntry(
  walletId: string,
  kind: EntryKind,
  amountCents: number,
  memo: string,
  createdAt: Date,
): Entry {
  const entry = new Entry();
  entry.walletId = walletId;
  entry.kind = kind;
  entry.amountCents = amountCents;
  entry.memo = memo;
  entry.createdAt = createdAt;
  return entry;
}

// ---------------------------------------------------------------------------
// service
// ---------------------------------------------------------------------------

const service = defineService({
  name: 'app',
  description:
    'Multi-wallet ledger: wallets hold integer-cent balances, every movement is an immutable append-only Entry.',
  methods: {
    createWallet: {
      description:
        'Create a wallet with a zero balance. Currency defaults to PLN.',
      schema: {
        type: 'object',
        properties: {
          owner: { type: 'string', description: 'Wallet owner name' },
          currency: {
            type: 'string',
            description: '3-letter ISO currency code, default PLN',
          },
        },
        required: ['owner'],
        additionalProperties: false,
      },
      input(value: unknown) {
        const record = asRecord(value, ['owner', 'currency']);
        return {
          owner: asNonEmptyString(record.owner, 'owner'),
          currency: asCurrency(record.currency),
        };
      },
      async handle(
        _context: unknown,
        input: { owner: string; currency: string },
      ) {
        const now = new Date();
        const wallet = new Wallet();
        wallet.owner = input.owner;
        wallet.currency = input.currency;
        wallet.balanceCents = 0;
        wallet.createdAt = now;
        wallet.updatedAt = now;
        const saved = await wallets.save(wallet);
        return walletView(saved);
      },
    },

    getWallet: {
      description: 'Fetch a single wallet by its identity.',
      schema: {
        type: 'object',
        properties: { walletId: { type: 'string' } },
        required: ['walletId'],
        additionalProperties: false,
      },
      input(value: unknown) {
        const record = asRecord(value, ['walletId']);
        return { walletId: asNonEmptyString(record.walletId, 'walletId') };
      },
      async handle(_context: unknown, input: { walletId: string }) {
        const wallet = await requireWallet(input.walletId);
        return walletView(wallet);
      },
    },

    listWallets: {
      description: 'List wallets, optionally filtered by owner.',
      schema: {
        type: 'object',
        properties: { owner: { type: 'string' } },
        additionalProperties: false,
      },
      input(value: unknown) {
        const record = asRecord(value, ['owner']);
        return { owner: asOptionalOwner(record.owner) };
      },
      async handle(_context: unknown, input: { owner?: string }) {
        const owner = input.owner;
        const found = await wallets.list({
          where: (wallet) => owner === undefined || wallet.owner === owner,
          orderBy: (wallet) => wallet.createdAt,
          order: 'asc',
        });
        return found.map(walletView);
      },
    },

    deposit: {
      description: 'Credit a wallet and append a deposit entry.',
      schema: {
        type: 'object',
        properties: {
          walletId: { type: 'string' },
          amountCents: { type: 'integer', minimum: 1 },
          memo: { type: 'string' },
        },
        required: ['walletId', 'amountCents'],
        additionalProperties: false,
      },
      input(value: unknown) {
        const record = asRecord(value, ['walletId', 'amountCents', 'memo']);
        return {
          walletId: asNonEmptyString(record.walletId, 'walletId'),
          amountCents: asPositiveCents(record.amountCents, 'amountCents'),
          memo: asOptionalString(record.memo, 'memo', ''),
        };
      },
      async handle(
        _context: unknown,
        input: { walletId: string; amountCents: number; memo: string },
      ) {
        const wallet = await requireWallet(input.walletId);
        const now = new Date();
        await wallets.update(wallet.identity, (current) => {
          current.balanceCents = current.balanceCents + input.amountCents;
          current.updatedAt = now;
        });
        const entry = await ledger.save(
          newEntry(
            wallet.identity,
            'deposit',
            input.amountCents,
            input.memo,
            now,
          ),
        );
        const updated = await requireWallet(wallet.identity);
        return { wallet: walletView(updated), entry: entryView(entry) };
      },
    },

    withdraw: {
      description:
        'Debit a wallet and append a withdraw entry. Rejects insufficient funds.',
      schema: {
        type: 'object',
        properties: {
          walletId: { type: 'string' },
          amountCents: { type: 'integer', minimum: 1 },
          memo: { type: 'string' },
        },
        required: ['walletId', 'amountCents'],
        additionalProperties: false,
      },
      input(value: unknown) {
        const record = asRecord(value, ['walletId', 'amountCents', 'memo']);
        return {
          walletId: asNonEmptyString(record.walletId, 'walletId'),
          amountCents: asPositiveCents(record.amountCents, 'amountCents'),
          memo: asOptionalString(record.memo, 'memo', ''),
        };
      },
      async handle(
        _context: unknown,
        input: { walletId: string; amountCents: number; memo: string },
      ) {
        const wallet = await requireWallet(input.walletId);
        if (wallet.balanceCents < input.amountCents) {
          throw new Error('insufficient funds');
        }
        const now = new Date();
        await wallets.update(wallet.identity, (current) => {
          current.balanceCents = current.balanceCents - input.amountCents;
          current.updatedAt = now;
        });
        const entry = await ledger.save(
          newEntry(
            wallet.identity,
            'withdraw',
            input.amountCents,
            input.memo,
            now,
          ),
        );
        const updated = await requireWallet(wallet.identity);
        return { wallet: walletView(updated), entry: entryView(entry) };
      },
    },

    transfer: {
      description:
        'Move funds between two wallets, writing one transfer_out and one transfer_in entry.',
      schema: {
        type: 'object',
        properties: {
          fromWalletId: { type: 'string' },
          toWalletId: { type: 'string' },
          amountCents: { type: 'integer', minimum: 1 },
          memo: { type: 'string' },
        },
        required: ['fromWalletId', 'toWalletId', 'amountCents'],
        additionalProperties: false,
      },
      input(value: unknown) {
        const record = asRecord(value, [
          'fromWalletId',
          'toWalletId',
          'amountCents',
          'memo',
        ]);
        const fromWalletId = asNonEmptyString(
          record.fromWalletId,
          'fromWalletId',
        );
        const toWalletId = asNonEmptyString(record.toWalletId, 'toWalletId');
        if (fromWalletId === toWalletId) {
          throw new Error(
            'fromWalletId and toWalletId must be different wallets',
          );
        }
        return {
          fromWalletId,
          toWalletId,
          amountCents: asPositiveCents(record.amountCents, 'amountCents'),
          memo: asOptionalString(record.memo, 'memo', ''),
        };
      },
      async handle(
        _context: unknown,
        input: {
          fromWalletId: string;
          toWalletId: string;
          amountCents: number;
          memo: string;
        },
      ) {
        const from = await requireWalletBy(input.fromWalletId, 'fromWalletId');
        const to = await requireWalletBy(input.toWalletId, 'toWalletId');
        if (from.identity === to.identity) {
          throw new Error(
            'fromWalletId and toWalletId must be different wallets',
          );
        }
        if (from.balanceCents < input.amountCents) {
          throw new Error('insufficient funds');
        }

        const now = new Date();
        await wallets.update(from.identity, (current) => {
          current.balanceCents = current.balanceCents - input.amountCents;
          current.updatedAt = now;
        });
        await wallets.update(to.identity, (current) => {
          current.balanceCents = current.balanceCents + input.amountCents;
          current.updatedAt = now;
        });

        const outEntry = await ledger.save(
          newEntry(
            from.identity,
            'transfer_out',
            input.amountCents,
            input.memo,
            now,
          ),
        );
        const inEntry = await ledger.save(
          newEntry(
            to.identity,
            'transfer_in',
            input.amountCents,
            input.memo,
            now,
          ),
        );

        const fromAfter = await requireWallet(from.identity);
        const toAfter = await requireWallet(to.identity);
        return {
          from: walletView(fromAfter),
          to: walletView(toAfter),
          entries: [entryView(outEntry), entryView(inEntry)],
        };
      },
    },

    history: {
      description: 'Paginated ledger entries for one wallet, newest first.',
      schema: {
        type: 'object',
        properties: {
          walletId: { type: 'string' },
          limit: { type: 'integer', minimum: 1, maximum: 200 },
          offset: { type: 'integer', minimum: 0 },
        },
        required: ['walletId'],
        additionalProperties: false,
      },
      input(value: unknown) {
        const record = asRecord(value, ['walletId', 'limit', 'offset']);
        return {
          walletId: asNonEmptyString(record.walletId, 'walletId'),
          limit: asLimit(record.limit),
          offset: asOffset(record.offset),
        };
      },
      async handle(
        _context: unknown,
        input: { walletId: string; limit: number; offset: number },
      ) {
        const wallet = await requireWallet(input.walletId);
        const matches = (entry: Entry) => entry.walletId === wallet.identity;
        const total = await ledger.count({ where: matches });
        const page = await ledger.list({
          where: matches,
          orderBy: (entry) => entry.createdAt,
          order: 'desc',
          limit: input.limit,
          offset: input.offset,
        });
        return {
          walletId: wallet.identity,
          total,
          limit: input.limit,
          offset: input.offset,
          items: page.map(entryView),
        };
      },
    },

    summary: {
      description: 'Balance plus number of ledger entries for one wallet.',
      schema: {
        type: 'object',
        properties: { walletId: { type: 'string' } },
        required: ['walletId'],
        additionalProperties: false,
      },
      input(value: unknown) {
        const record = asRecord(value, ['walletId']);
        return { walletId: asNonEmptyString(record.walletId, 'walletId') };
      },
      async handle(_context: unknown, input: { walletId: string }) {
        const wallet = await requireWallet(input.walletId);
        const entries = await ledger.count({
          where: (entry) => entry.walletId === wallet.identity,
        });
        return {
          walletId: wallet.identity,
          balanceCents: wallet.balanceCents,
          entries,
        };
      },
    },
  },
});

const handler = createHttpHandler({ services: [service] });

Deno.serve({ port: 8000, hostname: '0.0.0.0' }, handler);
