export interface BuildOptions {
  image: string;
  directory: string;
}

export interface RunOptions {
  image: string;
  name: string;
  dataDir: string;
  appPort: number;
  memory: string;
  cpus: string;
  env?: Record<string, string>;
}

export interface RunningContainer {
  id: string;
  name: string;
  hostPort: number;
}

export interface ContainerRuntime {
  readonly name: string;
  available(): Promise<boolean>;
  build(options: BuildOptions): Promise<void>;
  run(options: RunOptions): Promise<RunningContainer>;
  stop(name: string): Promise<void>;
  logs(name: string, tail?: number): Promise<string>;
}

export async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitForHealth(
  port: number,
  timeoutMs = 45_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(2_000),
      });

      if (response.ok) return;
      lastError = new Error(`health returned ${response.status}`);
    } catch (error) {
      lastError = error;
    }

    await delay(500);
  }

  throw new Error(
    `Container did not become healthy: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  );
}
