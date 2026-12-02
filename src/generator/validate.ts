import { RuntimeManifest } from '../atoms/app.ts';

export interface GeneratedOutput {
  summary: string;
  manifest: RuntimeManifest;
  files: Record<string, string>;
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

const ALLOWED_IMPORTS = new Set([
  'atoms',
  'atoms/app',
  'atoms/stream',
  'atoms/service',
]);

const ALLOWED_FILES = new Set(['mod.ts', 'README.md']);

const IMPORT_PATTERN =
  /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;

const DYNAMIC_IMPORT_PATTERN = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

const FORBIDDEN: Array<[RegExp, string]> = [
  [/\beval\s*\(/, 'eval() is forbidden'],
  [/\bnew\s+Function\s*\(/, 'new Function() is forbidden'],
  [/(^|[^.\w])Function\s*\(/, 'Function() is forbidden'],
  [/\bfetch\s*\(/, 'fetch() is forbidden inside app containers'],
  [/\bDeno\.Command\b/, 'Deno.Command is forbidden'],
  [/\bDeno\.run\b/, 'Deno.run is forbidden'],
  [/\bDeno\.open\b/, 'Deno.open is forbidden'],
  [/\bDeno\.read(File|TextFile|Dir)\b/, 'direct Deno reads are forbidden'],
  [/\bDeno\.write(File|TextFile)\b/, 'direct Deno writes are forbidden'],
  [
    /\bDeno\.(remove|mkdir|stat|chdir|cwd|env|exit)\b/,
    'Deno host API is forbidden',
  ],
  [/\bprocess\b/, 'process is forbidden'],
  [/\brequire\s*\(/, 'require() is forbidden'],
  [/\bchild_process\b/, 'child_process is forbidden'],
  [/\.identity\s*=/, 'identity is readonly; do not assign it'],
];

function collectImports(source: string): string[] {
  const specifiers: string[] = [];

  for (const match of source.matchAll(IMPORT_PATTERN)) {
    specifiers.push(match[1]);
  }
  for (const match of source.matchAll(DYNAMIC_IMPORT_PATTERN)) {
    specifiers.push(`dynamic:${match[1]}`);
  }

  return specifiers;
}

export function validateModSource(source: string): ValidationResult {
  const errors: string[] = [];

  if (source.length > 200_000) {
    errors.push('mod.ts is larger than 200 KB');
  }

  for (const specifier of collectImports(source)) {
    if (specifier.startsWith('dynamic:')) {
      errors.push(
        `Dynamic import is forbidden: ${specifier.slice('dynamic:'.length)}`,
      );
      continue;
    }

    if (!ALLOWED_IMPORTS.has(specifier)) {
      errors.push(
        `Import "${specifier}" is not allowed. Allowed: ${
          [...ALLOWED_IMPORTS].join(', ')
        }`,
      );
    }
  }

  for (const [pattern, message] of FORBIDDEN) {
    if (pattern.test(source)) errors.push(message);
  }

  if (!/\bcreateFs\s*\(\s*['"]\/data['"]\s*\)/.test(source)) {
    errors.push("mod.ts must call createFs('/data')");
  }
  if (!/\bcreateHttpHandler\s*\(/.test(source)) {
    errors.push('mod.ts must use createHttpHandler(...)');
  }
  if (!/\bDeno\.serve\s*\(/.test(source)) {
    errors.push('mod.ts must call Deno.serve(...)');
  }
  if (!/\bname\s*:\s*['"]app['"]/.test(source)) {
    errors.push('The service must be named "app"');
  }

  return { ok: errors.length === 0, errors };
}

export function validateGeneratedOutput(
  output: GeneratedOutput,
): ValidationResult {
  const errors: string[] = [];

  if (!output || typeof output !== 'object') {
    return { ok: false, errors: ['Output must be an object'] };
  }

  if (!output.manifest || !Array.isArray(output.manifest.methods)) {
    errors.push('manifest.methods must be an array');
  } else if (output.manifest.methods.length === 0) {
    errors.push('manifest.methods must contain at least one method');
  }

  const files = output.files ?? {};
  const names = Object.keys(files);

  if (!names.includes('mod.ts')) {
    errors.push('files.mod.ts is required');
  }

  for (const name of names) {
    if (!ALLOWED_FILES.has(name)) {
      errors.push(`Unexpected generated file: ${name}`);
    }
  }

  if (typeof files['mod.ts'] === 'string') {
    errors.push(...validateModSource(files['mod.ts']).errors);
  }

  if (
    files['README.md'] !== undefined &&
    typeof files['README.md'] === 'string' &&
    files['README.md'].length > 50_000
  ) {
    errors.push('README.md is larger than 50 KB');
  }

  return { ok: errors.length === 0, errors };
}
