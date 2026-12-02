export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Expected an object');
  }

  return value as Record<string, unknown>;
}

export function text(
  value: unknown,
  field: string,
  options: { min?: number; max?: number } = {},
): string {
  if (typeof value !== 'string') {
    throw new Error(`${field} must be a string`);
  }

  const min = options.min ?? 1;
  const max = options.max ?? 100_000;
  const trimmed = value.trim();

  if (trimmed.length < min) {
    throw new Error(`${field} must be at least ${min} characters`);
  }
  if (trimmed.length > max) {
    throw new Error(`${field} must be at most ${max} characters`);
  }

  return trimmed;
}

export function optionalText(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return text(value, 'value');
}

export function appName(value: unknown): string {
  const name = text(value, 'name', { min: 2, max: 41 });

  if (!/^[a-z][a-z0-9-]*$/.test(name)) {
    throw new Error(
      'name must start with a letter and contain only lowercase letters, numbers and "-"',
    );
  }

  return name;
}

export function positiveInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new Error(`${field} must be a positive integer`);
  }

  return value;
}
