import { assert, assertEquals, assertRejects } from 'asserts';
import { createFs } from 'atoms';
import { createRpcRouter } from 'atoms/app';
import { Config } from '../config.ts';
import { validOutput } from '../generator/fixtures.ts';
import { LlmClient, LlmRequest } from '../generator/llm.ts';
import {
  BuildOptions,
  ContainerRuntime,
  RunningContainer,
  RunOptions,
} from '../runtime/container.ts';
import { createRuntimeService } from './runtime.ts';

class MockLlm implements LlmClient {
  constructor(private readonly responses: string[]) {}

  generate(_request: LlmRequest) {
    const content = this.responses.shift();
    if (!content) throw new Error('No mock response left');

    return Promise.resolve({ content, model: 'mock', usage: {} });
  }
}

class FakeContainers implements ContainerRuntime {
  readonly name = 'fake';
  builds: BuildOptions[] = [];
  runs: RunOptions[] = [];
  stops: string[] = [];

  constructor(private readonly port: number) {}

  available(): Promise<boolean> {
    return Promise.resolve(true);
  }

  build(options: BuildOptions): Promise<void> {
    this.builds.push(options);
    return Promise.resolve();
  }

  run(options: RunOptions): Promise<RunningContainer> {
    this.runs.push(options);
    return Promise.resolve({
      id: `id-${this.runs.length}`,
      name: options.name,
      hostPort: this.port,
    });
  }

  stop(name: string): Promise<void> {
    this.stops.push(name);
    return Promise.resolve();
  }

  logs(): Promise<string> {
    return Promise.resolve('fake logs');
  }
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

Deno.test('runtime service queues, builds, calls and forks apps', async () => {
  const appServer = Deno.serve(
    { hostname: '127.0.0.1', port: 0 },
    async (request) => {
      const url = new URL(request.url);

      if (url.pathname === '/health') {
        return Response.json({ ok: true });
      }

      if (url.pathname === '/rpc') {
        const body = await request.json();
        return Response.json({ ok: true, result: { echo: body } });
      }

      return new Response('not found', { status: 404 });
    },
  );

  const port = appServer.addr.port;
  const directory = Deno.makeTempDirSync({ prefix: 'atoms-runtime-test-' });

  try {
    const config: Config = {
      hostname: '127.0.0.1',
      port: 0,
      token: 'test',
      serviceToken: 'service-test',
      dataDir: directory,
      atomsRef: 'ffa64f3fdd9a76b92f8879f52edaf9c3a13a417d',
      maxRepairAttempts: 0,
      llm: {
        apiUrl: 'http://unused',
        apiKey: 'unused',
        model: 'mock',
        temperature: 0,
        maxTokens: 1000,
        timeoutMs: 1000,
      },
      container: {
        runtime: 'podman',
        imagePrefix: 'test-app',
        appPort: 8000,
        memory: '128m',
        cpus: '0.25',
        runtimeUrl: 'http://host.containers.internal:8787',
      },
    };

    const store = createFs(`${directory}/control`);
    const llm = new MockLlm([
      JSON.stringify(validOutput('notes')),
      JSON.stringify(validOutput('notes-v2')),
    ]);
    const containers = new FakeContainers(port);
    const runtime = createRuntimeService({
      store,
      llm,
      containers,
      config,
    });
    runtime.start();
    const router = createRpcRouter([runtime.definition()]);

    const call = async <T>(method: string, args: unknown): Promise<T> => {
      const response = await router(
        { service: 'runtime', method, args },
        { actor: 'test', scopes: ['runtime.admin'] },
      );

      if (!response.ok) {
        throw new Error(`${response.error.code}: ${response.error.message}`);
      }

      return response.result as T;
    };

    const waitReady = async (app: string, version: number) => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const status = await call<{
          ready?: boolean;
          deployed?: boolean;
          active?: boolean;
          status: string;
          error?: string;
        }>('version', { app, version });

        if (status.ready && status.deployed && status.active) return status;
        if (status.status === 'failed') {
          throw new Error(`Version failed: ${status.error}`);
        }

        await wait(25);
      }

      throw new Error('Version did not become ready');
    };

    const created = await call<{
      app: { name: string; activeVersion?: number };
      version: { version: number; status: string };
      status: string;
    }>('create', {
      name: 'notes',
      prompt: 'Build a notes app with a ping method',
    });

    assertEquals(created.status, 'queued');
    assertEquals(created.version.status, 'queued');
    assertEquals(created.app.activeVersion, undefined);

    await waitReady('notes', 1);

    const ready = await call<{
      version: number;
      ready: boolean;
      status: string;
    }>('version', { app: 'notes', version: 1 });
    assertEquals(ready.ready, true);

    assertEquals(containers.builds.length, 1);
    assertEquals(containers.runs.length, 1);

    const called = await call<{ result: { echo: { service: string } } }>(
      'call',
      { app: 'notes', method: 'ping', args: {} },
    );
    assertEquals(called.result.echo.service, 'app');

    const iterated = await call<{
      version: { version: number; status: string };
      status: string;
    }>('iterate', {
      app: 'notes',
      prompt: 'Change the ping response',
    });
    assertEquals(iterated.status, 'queued');
    assertEquals(iterated.version.version, 2);

    await waitReady('notes', 2);

    assertEquals(containers.runs.length, 2);
    assertEquals(containers.stops.length, 1);

    const listed = await call<Array<{ name: string }>>('list', {});
    assertEquals(listed.map((app) => app.name), ['notes']);

    const versions = await call<Array<{ version: number }>>(
      'versions',
      { app: 'notes' },
    );
    assertEquals(versions.map((version) => version.version), [1, 2]);

    const withFiles = await call<{ files: Record<string, string> }>(
      'version',
      { app: 'notes', version: 1, includeFiles: true },
    );
    assert(withFiles.files['mod.ts'].includes("createFs('/data')"));

    const rolledBack = await call<{ app: { activeVersion: number } }>(
      'rollback',
      { app: 'notes' },
    );
    assertEquals(rolledBack.app.activeVersion, 1);
    assertEquals(containers.runs.length, 3);

    await Deno.writeTextFile(
      `${directory}/apps/notes/data/marker.txt`,
      'production data',
    );

    const forked = await call<{
      app: { name: string; sourceVersion: number; dataMode: string };
      versions: number;
    }>('fork', {
      app: 'notes',
      name: 'notes-fork',
      fromVersion: 2,
      data: 'copy',
    });
    assertEquals(forked.app.name, 'notes-fork');
    assertEquals(forked.app.sourceVersion, 2);
    assertEquals(forked.app.dataMode, 'copy');
    assertEquals(forked.versions, 2);
    assertEquals(
      await Deno.readTextFile(
        `${directory}/apps/notes-fork/data/marker.txt`,
      ),
      'production data',
    );

    const emptyFork = await call<{ app: { name: string } }>('fork', {
      app: 'notes',
      name: 'notes-empty',
      data: 'empty',
    });
    assertEquals(emptyFork.app.name, 'notes-empty');
    await assertRejects(
      () => Deno.stat(`${directory}/apps/notes-empty/data/marker.txt`),
      Deno.errors.NotFound,
    );

    const promoted = await call<{
      status: string;
      version: { version: number };
    }>('promote', { app: 'notes', fork: 'notes-fork' });
    assertEquals(promoted.status, 'queued');
    assertEquals(promoted.version.version, 3);
    await waitReady('notes', 3);

    const promotedActive = await call<{ app: { activeVersion: number } }>(
      'get',
      {
        app: 'notes',
      },
    );
    assertEquals(promotedActive.app.activeVersion, 3);

    const logs = await call<{ logs: string }>('logs', { app: 'notes' });
    assertEquals(logs.logs, 'fake logs');

    const usage = await call<{
      apps: Array<{ app: string; interfaces: string[] }>;
    }>('usage', {});
    assertEquals(usage.apps[0].app, 'notes');
    assert(usage.apps[0].interfaces.includes('ping'));

    const bundle = await runtime.download('notes');
    assert(bundle.bytes.byteLength > 0);
    const magic = new Uint8Array(bundle.bytes, 0, 2);
    assertEquals([...magic], [0x50, 0x4b]);

    const stopped = await call<{ stopped: number }>('stop', { app: 'notes' });
    assertEquals(stopped.stopped, 1);

    runtime.stopWorker();
  } finally {
    await appServer.shutdown();
    Deno.removeSync(directory, { recursive: true });
  }
});
