export type ContainerRuntimeName = 'podman' | 'docker';

export interface LlmConfig {
  apiUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxTokens: number;
  referer?: string;
  title?: string;
  timeoutMs: number;
}

export interface ContainerConfig {
  runtime: ContainerRuntimeName;
  imagePrefix: string;
  appPort: number;
  memory: string;
  cpus: string;
  /** Control plane URL reachable from inside the app container. */
  runtimeUrl: string;
}

export interface Config {
  hostname: string;
  port: number;
  token: string;
  serviceToken: string;
  dataDir: string;
  atomsRef: string;
  maxRepairAttempts: number;
  llm: LlmConfig;
  container: ContainerConfig;
}

function absolutePath(path: string): string {
  if (path.startsWith('/')) return path.replace(/\/+$/, '');
  return `${Deno.cwd()}/${path}`.replace(/\/+/g, '/').replace(/\/+$/, '');
}

function numberEnv(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;

  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new Error(`${name} must be a number`);
  }

  return value;
}

export function loadConfig(
  env: Record<string, string | undefined> = Deno.env.toObject(),
): Config {
  const apiKey = env.OPENROUTER_API_KEY ?? env.LLM_API_KEY ?? '';

  if (!apiKey) {
    throw new Error(
      'OPENROUTER_API_KEY is required (set it in .env or the environment)',
    );
  }

  const runtime = (env.CONTAINER_RUNTIME ?? 'podman').toLowerCase();
  if (runtime !== 'podman' && runtime !== 'docker') {
    throw new Error('CONTAINER_RUNTIME must be "podman" or "docker"');
  }

  return {
    hostname: env.HOSTNAME ?? '127.0.0.1',
    port: numberEnv(env, 'PORT', 8787),
    token: env.ATOMS_RUNTIME_TOKEN ?? 'atoms-local-dev',
    serviceToken: env.ATOMS_SERVICE_TOKEN ?? 'atoms-service-local',
    dataDir: absolutePath(env.DATA_DIR ?? './data'),
    atomsRef: env.ATOMS_REF ??
      'ffa64f3fdd9a76b92f8879f52edaf9c3a13a417d',
    maxRepairAttempts: numberEnv(env, 'MAX_REPAIR_ATTEMPTS', 2),
    llm: {
      apiUrl: env.LLM_API_URL ??
        'https://openrouter.ai/api/v1/chat/completions',
      apiKey,
      model: env.LLM_MODEL ?? 'deepseek/deepseek-v4.1-flash',
      temperature: numberEnv(env, 'LLM_TEMPERATURE', 0),
      maxTokens: numberEnv(env, 'LLM_MAX_TOKENS', 32000),
      referer: env.OPENROUTER_REFERER,
      title: env.OPENROUTER_TITLE ?? 'atoms-runtime',
      timeoutMs: numberEnv(env, 'LLM_TIMEOUT_MS', 180_000),
    },
    container: {
      runtime,
      imagePrefix: env.APP_IMAGE_PREFIX ?? 'atoms-app',
      appPort: numberEnv(env, 'APP_PORT', 8000),
      memory: env.APP_MEMORY ?? '256m',
      cpus: env.APP_CPUS ?? '0.5',
      runtimeUrl: env.CONTAINER_RUNTIME_URL ??
        'http://host.containers.internal:8787',
    },
  };
}
