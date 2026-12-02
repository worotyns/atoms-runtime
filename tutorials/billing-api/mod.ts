import { Atom, createFs } from 'atoms';
import { createHttpHandler, defineService } from 'atoms/app';

type Granularity = '15m' | '1h' | '1d' | '1w' | '1m' | '1y';
type HistorySource = 'events' | Granularity;

const GRANULARITIES: Granularity[] = ['15m', '1h', '1d', '1w', '1m', '1y'];
const SOURCES: HistorySource[] = [
  'events',
  '15m',
  '1h',
  '1d',
  '1w',
  '1m',
  '1y',
];

const UNIT_PRICE_PLN = 0.0001;

const store = createFs('/data');

class UsageEvent extends Atom {
  id: string = '';
  user: string = '';
  usage: number = 0;
  at: Date = new Date(0);
}

class UsageBucket extends Atom {
  id: string = '';
  user: string = '';
  granularity: string = '';
  bucketStart: Date = new Date(0);
  usage: number = 0;
}

const events = store.collection(UsageEvent);
const buckets = store.collection(UsageBucket);

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function roundPln(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function costPlnFor(usage: number): number {
  return roundPln(usage * UNIT_PRICE_PLN);
}

function floor15(d: Date): Date {
  const step = 15 * MINUTE_MS;
  return new Date(Math.floor(d.getTime() / step) * step);
}

function floorHour(d: Date): Date {
  return new Date(Math.floor(d.getTime() / HOUR_MS) * HOUR_MS);
}

function floorDay(d: Date): Date {
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
  );
}

function floorWeek(d: Date): Date {
  const dayStart = floorDay(d);
  const dow = dayStart.getUTCDay();
  const sinceMonday = (dow + 6) % 7;
  return new Date(dayStart.getTime() - sinceMonday * DAY_MS);
}

function floorMonth(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

function floorYear(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
}

function bucketStartFor(g: Granularity, d: Date): Date {
  switch (g) {
    case '15m':
      return floor15(d);
    case '1h':
      return floorHour(d);
    case '1d':
      return floorDay(d);
    case '1w':
      return floorWeek(d);
    case '1m':
      return floorMonth(d);
    case '1y':
      return floorYear(d);
  }
}

function requireObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('input must be a JSON object');
  }
  return value as Record<string, unknown>;
}

interface RecordUsageInput {
  user: string;
  usage: number;
  at: Date;
}

interface HistoryInput {
  source: HistorySource;
  user?: string;
  limit: number;
  offset: number;
}

interface SummaryInput {
  user?: string;
}

interface BucketDelta {
  granularity: Granularity;
  bucketStart: string;
  usage: number;
  costPln: number;
}

interface HistoryEventItem {
  id: string;
  user: string;
  usage: number;
  at: string;
  costPln: number;
}

interface HistoryBucketItem {
  bucketStart: string;
  usage: number;
  costPln: number;
}

const service = defineService({
  name: 'app',
  description:
    'Billing usage API: records raw usage events and maintains pre-aggregated UTC buckets, priced at UNIT_PRICE_PLN per usage unit.',
  methods: {
    recordUsage: {
      description:
        'Record a raw usage event and increment the matching 15m/1h/1d/1w/1m/1y UTC buckets.',
      schema: {
        type: 'object',
        properties: {
          user: {
            type: 'string',
            minLength: 1,
            description: 'Non-empty user identifier',
          },
          usage: {
            type: 'integer',
            minimum: 1,
            description: 'Positive safe integer amount of usage',
          },
          at: {
            type: 'string',
            description: 'Optional ISO 8601 timestamp; defaults to now',
          },
        },
        required: ['user', 'usage'],
        additionalProperties: false,
      },
      input(value: unknown): RecordUsageInput {
        const raw = requireObject(value);
        const userRaw = raw.user;
        if (typeof userRaw !== 'string' || userRaw.trim().length === 0) {
          throw new Error('user must be a non-empty string');
        }
        const usageRaw = raw.usage;
        if (
          typeof usageRaw !== 'number' ||
          !Number.isSafeInteger(usageRaw) ||
          usageRaw <= 0
        ) {
          throw new Error('usage must be a positive safe integer');
        }
        let at: Date;
        const atRaw = raw.at;
        if (atRaw === undefined || atRaw === null) {
          at = new Date();
        } else if (atRaw instanceof Date) {
          at = atRaw;
        } else if (typeof atRaw === 'string') {
          const parsed = new Date(atRaw);
          if (Number.isNaN(parsed.getTime())) {
            throw new Error('at must be a valid ISO 8601 date string');
          }
          at = parsed;
        } else {
          throw new Error('at must be an ISO 8601 date string');
        }
        return { user: userRaw.trim(), usage: usageRaw, at };
      },
      async handle(_context: unknown, input: RecordUsageInput) {
        const event = new UsageEvent();
        event.id = crypto.randomUUID();
        event.user = input.user;
        event.usage = input.usage;
        event.at = input.at;
        await events.save(event);

        const existing = await buckets.list();
        const results: BucketDelta[] = [];

        for (const granularity of GRANULARITIES) {
          const start = bucketStartFor(granularity, input.at);
          const startMs = start.getTime();
          const match = existing.find(
            (b) =>
              b.user === input.user &&
              b.granularity === granularity &&
              b.bucketStart.getTime() === startMs,
          );
          if (match) {
            match.usage = match.usage + input.usage;
            await buckets.save(match);
            results.push({
              granularity,
              bucketStart: start.toISOString(),
              usage: match.usage,
              costPln: costPlnFor(match.usage),
            });
          } else {
            const bucket = new UsageBucket();
            bucket.id = crypto.randomUUID();
            bucket.user = input.user;
            bucket.granularity = granularity;
            bucket.bucketStart = start;
            bucket.usage = input.usage;
            await buckets.save(bucket);
            existing.push(bucket);
            results.push({
              granularity,
              bucketStart: start.toISOString(),
              usage: bucket.usage,
              costPln: costPlnFor(bucket.usage),
            });
          }
        }

        return {
          eventId: event.id,
          at: input.at.toISOString(),
          usage: input.usage,
          costPln: costPlnFor(input.usage),
          unitPricePln: UNIT_PRICE_PLN,
          buckets: results,
        };
      },
    },

    history: {
      description:
        'Paginated history of raw events or of a single granularity of buckets, newest first, each item priced in PLN.',
      schema: {
        type: 'object',
        properties: {
          source: {
            type: 'string',
            enum: ['events', '15m', '1h', '1d', '1w', '1m', '1y'],
            description:
              "Either 'events' or a bucket granularity; defaults to 'events'",
          },
          user: {
            type: 'string',
            minLength: 1,
            description: 'Optional user filter',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 100,
            description: 'Page size, defaults to 20, max 100',
          },
          offset: {
            type: 'integer',
            minimum: 0,
            description: 'Page offset, defaults to 0',
          },
        },
        additionalProperties: false,
      },
      input(value: unknown): HistoryInput {
        const raw = requireObject(value);
        const sourceRaw = raw.source === undefined || raw.source === null
          ? 'events'
          : raw.source;
        if (
          typeof sourceRaw !== 'string' ||
          !(SOURCES as string[]).includes(sourceRaw)
        ) {
          throw new Error(
            'source must be one of: events, 15m, 1h, 1d, 1w, 1m, 1y',
          );
        }
        let user: string | undefined;
        const userRaw = raw.user;
        if (userRaw !== undefined && userRaw !== null) {
          if (typeof userRaw !== 'string' || userRaw.trim().length === 0) {
            throw new Error('user must be a non-empty string');
          }
          user = userRaw.trim();
        }
        let limit = 20;
        const limitRaw = raw.limit;
        if (limitRaw !== undefined && limitRaw !== null) {
          if (
            typeof limitRaw !== 'number' ||
            !Number.isSafeInteger(limitRaw) ||
            limitRaw < 1
          ) {
            throw new Error('limit must be a positive integer');
          }
          limit = Math.min(limitRaw, 100);
        }
        let offset = 0;
        const offsetRaw = raw.offset;
        if (offsetRaw !== undefined && offsetRaw !== null) {
          if (
            typeof offsetRaw !== 'number' ||
            !Number.isSafeInteger(offsetRaw) ||
            offsetRaw < 0
          ) {
            throw new Error('offset must be a non-negative integer');
          }
          offset = offsetRaw;
        }
        const source: HistorySource = sourceRaw === 'events'
          ? 'events'
          : (sourceRaw as Granularity);
        return { source, user, limit, offset };
      },
      async handle(_context: unknown, input: HistoryInput) {
        if (input.source === 'events') {
          let all = await events.list();
          if (input.user !== undefined) {
            const target = input.user;
            all = all.filter((e) => e.user === target);
          }
          all.sort((a, b) => {
            const diff = b.at.getTime() - a.at.getTime();
            if (diff !== 0) return diff;
            if (a.id === b.id) return 0;
            return a.id < b.id ? 1 : -1;
          });
          const total = all.length;
          const page = all.slice(input.offset, input.offset + input.limit);
          const items: HistoryEventItem[] = page.map((e) => ({
            id: e.id,
            user: e.user,
            usage: e.usage,
            at: e.at.toISOString(),
            costPln: costPlnFor(e.usage),
          }));
          const base = {
            source: input.source,
            unitPricePln: UNIT_PRICE_PLN,
            total,
            limit: input.limit,
            offset: input.offset,
            items,
          };
          return input.user === undefined
            ? base
            : { ...base, user: input.user };
        }

        const granularity = input.source;
        let all = await buckets.list();
        all = all.filter((b) => b.granularity === granularity);
        if (input.user !== undefined) {
          const target = input.user;
          all = all.filter((b) => b.user === target);
        }

        const merged = new Map<number, HistoryBucketItem>();
        for (const b of all) {
          const key = b.bucketStart.getTime();
          const current = merged.get(key);
          if (current) {
            current.usage = current.usage + b.usage;
            current.costPln = costPlnFor(current.usage);
          } else {
            merged.set(key, {
              bucketStart: b.bucketStart.toISOString(),
              usage: b.usage,
              costPln: costPlnFor(b.usage),
            });
          }
        }

        const ordered = Array.from(merged.values()).sort(
          (a, b) =>
            new Date(b.bucketStart).getTime() -
            new Date(a.bucketStart).getTime(),
        );
        const total = ordered.length;
        const items = ordered.slice(input.offset, input.offset + input.limit);
        const base = {
          source: input.source,
          unitPricePln: UNIT_PRICE_PLN,
          total,
          limit: input.limit,
          offset: input.offset,
          items,
        };
        return input.user === undefined ? base : { ...base, user: input.user };
      },
    },

    summary: {
      description:
        'Total raw usage and its PLN cost, optionally restricted to one user, priced at UNIT_PRICE_PLN per usage unit.',
      schema: {
        type: 'object',
        properties: {
          user: {
            type: 'string',
            minLength: 1,
            description: 'Optional user filter',
          },
        },
        additionalProperties: false,
      },
      input(value: unknown): SummaryInput {
        const raw = requireObject(value);
        const userRaw = raw.user;
        if (userRaw === undefined || userRaw === null) {
          return {};
        }
        if (typeof userRaw !== 'string' || userRaw.trim().length === 0) {
          throw new Error('user must be a non-empty string');
        }
        return { user: userRaw.trim() };
      },
      async handle(_context: unknown, input: SummaryInput) {
        let all = await events.list();
        if (input.user !== undefined) {
          const target = input.user;
          all = all.filter((e) => e.user === target);
        }
        let totalUsage = 0;
        for (const e of all) {
          totalUsage += e.usage;
        }
        const base = {
          totalUsage,
          totalCostPln: costPlnFor(totalUsage),
          unitPricePln: UNIT_PRICE_PLN,
          events: all.length,
        };
        return input.user === undefined ? base : { ...base, user: input.user };
      },
    },
  },
});

const handler = createHttpHandler({ services: [service] });
Deno.serve({ port: 8000, hostname: '0.0.0.0' }, handler);
