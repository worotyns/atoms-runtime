import { Collection, Store, withKeyLock } from 'atoms';
import {
  defineService,
  RpcError,
  RpcErrorCode,
  ServiceDefinition,
} from 'atoms/app';
import { Queue, QueueWorker } from 'atoms/stream';
import {
  RuntimeApp,
  RuntimeAppVersion,
  RuntimeDeployment,
} from '../atoms/app.ts';
import { Config } from '../config.ts';
import { generateApp } from '../generator/generate.ts';
import { LlmClient } from '../generator/llm.ts';
import { ContainerRuntime, waitForHealth } from '../runtime/container.ts';
import { appName, positiveInteger, record, text } from '../validation.ts';

export interface RuntimeServiceDeps {
  store: Store;
  llm: LlmClient;
  containers: ContainerRuntime;
  config: Config;
  fetchImpl?: typeof fetch;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await Deno.writeTextFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

function imageName(prefix: string, app: string, version: number): string {
  return `${prefix}-${app}-${version}`.toLowerCase().replace(
    /[^a-z0-9_.-]+/g,
    '-',
  );
}

function containerName(prefix: string, app: string, version: number): string {
  return `${prefix}-${app}-${version}-${crypto.randomUUID().slice(0, 8)}`
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '-');
}

interface BuildJob {
  app: string;
  version: number;
  prompt: string;
  mode: 'create' | 'iterate' | 'promote';
  parentVersion?: number;
  sourceApp?: string;
  sourceVersion?: number;
}

export class RuntimeService {
  private readonly appCollection: Collection<RuntimeApp>;
  private readonly versionCollection: Collection<RuntimeAppVersion>;
  private readonly deploymentCollection: Collection<RuntimeDeployment>;
  private readonly buildQueue: Queue;
  private readonly fetchImpl: typeof fetch;
  private worker?: QueueWorker;

  constructor(private readonly deps: RuntimeServiceDeps) {
    this.appCollection = deps.store.collection(RuntimeApp);
    this.versionCollection = deps.store.collection(RuntimeAppVersion);
    this.deploymentCollection = deps.store.collection(RuntimeDeployment);
    this.buildQueue = new Queue(deps.store, {
      leaseMs: 15 * 60_000,
      maxAttempts: 1,
      retryDelayMs: 0,
    });
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  start(): void {
    if (this.worker) return;

    this.worker = this.buildQueue.worker(
      'runtime-builds',
      'runtime-worker',
      async (job) => await this.runBuild(job.payload as BuildJob),
      { pollMs: 250 },
    );

    void this.worker.run();
  }

  stopWorker(): void {
    this.worker?.stop();
    this.worker = undefined;
  }

  definition(): ServiceDefinition {
    return defineService({
      name: 'runtime',
      description: 'LLM-generated atoms apps, versioned and run in containers',
      methods: {
        create: {
          description: 'Queue generation of v1 for a new app',
          scopes: ['runtime.admin'],
          schema: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              prompt: { type: 'string' },
            },
            required: ['name', 'prompt'],
          },
          input: (value) => {
            const input = record(value);
            return {
              name: appName(input.name),
              prompt: text(input.prompt, 'prompt', { min: 10, max: 20_000 }),
            };
          },
          handle: async (_context, input) => await this.create(input),
        },

        iterate: {
          description: 'Queue generation of the next version',
          scopes: ['runtime.admin'],
          schema: {
            type: 'object',
            properties: {
              app: { type: 'string' },
              prompt: { type: 'string' },
            },
            required: ['app', 'prompt'],
          },
          input: (value) => {
            const input = record(value);
            return {
              app: text(input.app, 'app', { max: 41 }),
              prompt: text(input.prompt, 'prompt', { min: 10, max: 20_000 }),
            };
          },
          handle: async (_context, input) => await this.iterate(input),
        },

        list: {
          description: 'List apps and their active versions',
          scopes: ['runtime.admin'],
          input: () => ({}),
          handle: async () => await this.list(),
        },

        get: {
          description:
            'Get app metadata, version statuses and active deployment',
          scopes: ['runtime.admin'],
          schema: {
            type: 'object',
            properties: { app: { type: 'string' } },
            required: ['app'],
          },
          input: (value) => {
            const input = record(value);
            return { app: text(input.app, 'app', { max: 41 }) };
          },
          handle: async (_context, input) => await this.get(input.app),
        },

        usage: {
          description: 'Token/cost usage and generated interfaces',
          scopes: ['runtime.admin'],
          schema: {
            type: 'object',
            properties: { app: { type: 'string' } },
          },
          input: (value) => {
            const input = record(value ?? {});
            return {
              app: input.app === undefined
                ? undefined
                : text(input.app, 'app', { max: 41 }),
            };
          },
          handle: async (_context, input) => await this.usage(input.app),
        },

        versions: {
          description: 'List version metadata for an app',
          scopes: ['runtime.admin'],
          schema: {
            type: 'object',
            properties: { app: { type: 'string' } },
            required: ['app'],
          },
          input: (value) => {
            const input = record(value);
            return { app: text(input.app, 'app', { max: 41 }) };
          },
          handle: async (_context, input) => await this.versions(input.app),
        },

        version: {
          description: 'Get one version status, optionally with source files',
          scopes: ['runtime.admin'],
          schema: {
            type: 'object',
            properties: {
              app: { type: 'string' },
              version: { type: 'integer', minimum: 1 },
              includeFiles: { type: 'boolean' },
            },
            required: ['app', 'version'],
          },
          input: (value) => {
            const input = record(value);
            return {
              app: text(input.app, 'app', { max: 41 }),
              version: positiveInteger(input.version, 'version'),
              includeFiles: input.includeFiles === true,
            };
          },
          handle: async (_context, input) =>
            await this.version(input.app, input.version, input.includeFiles),
        },

        deploy: {
          description: 'Build (if needed) and run a specific version',
          scopes: ['runtime.admin'],
          schema: {
            type: 'object',
            properties: {
              app: { type: 'string' },
              version: { type: 'integer', minimum: 1 },
            },
            required: ['app', 'version'],
          },
          input: (value) => {
            const input = record(value);
            return {
              app: text(input.app, 'app', { max: 41 }),
              version: positiveInteger(input.version, 'version'),
            };
          },
          handle: async (_context, input) =>
            await this.deploy(input.app, input.version),
        },

        switch: {
          description: 'Switch the active version (deploy + health check)',
          scopes: ['runtime.admin'],
          schema: {
            type: 'object',
            properties: {
              app: { type: 'string' },
              version: { type: 'integer', minimum: 1 },
            },
            required: ['app', 'version'],
          },
          input: (value) => {
            const input = record(value);
            return {
              app: text(input.app, 'app', { max: 41 }),
              version: positiveInteger(input.version, 'version'),
            };
          },
          handle: async (_context, input) =>
            await this.deploy(input.app, input.version),
        },

        promote: {
          description:
            'Promote a fork version into the main app as a new version',
          scopes: ['runtime.admin'],
          schema: {
            type: 'object',
            properties: {
              app: { type: 'string' },
              fork: { type: 'string' },
              version: { type: 'integer', minimum: 1 },
            },
            required: ['app', 'fork'],
          },
          input: (value) => {
            const input = record(value);
            return {
              app: text(input.app, 'app', { max: 41 }),
              fork: text(input.fork, 'fork', { max: 41 }),
              version: input.version === undefined
                ? undefined
                : positiveInteger(input.version, 'version'),
            };
          },
          handle: async (_context, input) =>
            await this.promote(input.app, input.fork, input.version),
        },

        rollback: {
          description: 'Deploy the previous ready version',
          scopes: ['runtime.admin'],
          schema: {
            type: 'object',
            properties: { app: { type: 'string' } },
            required: ['app'],
          },
          input: (value) => {
            const input = record(value);
            return { app: text(input.app, 'app', { max: 41 }) };
          },
          handle: async (_context, input) => await this.rollback(input.app),
        },

        call: {
          description: 'Call a method on a running app version',
          scopes: ['runtime.admin'],
          schema: {
            type: 'object',
            properties: {
              app: { type: 'string' },
              version: { type: 'integer', minimum: 1 },
              method: { type: 'string' },
              args: { type: 'object' },
            },
            required: ['app', 'method'],
          },
          input: (value) => {
            const input = record(value);
            return {
              app: text(input.app, 'app', { max: 41 }),
              version: input.version === undefined
                ? undefined
                : positiveInteger(input.version, 'version'),
              method: text(input.method, 'method', { max: 100 }),
              args: input.args ?? {},
            };
          },
          handle: async (_context, input) => await this.call(input),
        },

        invoke: {
          description: 'Internal service-to-service app call',
          scopes: ['runtime.invoke'],
          schema: {
            type: 'object',
            properties: {
              app: { type: 'string' },
              version: { type: 'integer', minimum: 1 },
              method: { type: 'string' },
              args: { type: 'object' },
            },
            required: ['app', 'method'],
          },
          input: (value) => {
            const input = record(value);
            return {
              app: text(input.app, 'app', { max: 41 }),
              version: input.version === undefined
                ? undefined
                : positiveInteger(input.version, 'version'),
              method: text(input.method, 'method', { max: 100 }),
              args: input.args ?? {},
            };
          },
          handle: async (_context, input) => {
            const response = await this.call(input);
            // Service callers expect the app method result, not the runtime
            // wrapper { app, version, method, result }.
            return response.result;
          },
        },

        logs: {
          description: 'Read container logs for an app version',
          scopes: ['runtime.admin'],
          schema: {
            type: 'object',
            properties: {
              app: { type: 'string' },
              version: { type: 'integer', minimum: 1 },
            },
            required: ['app'],
          },
          input: (value) => {
            const input = record(value);
            return {
              app: text(input.app, 'app', { max: 41 }),
              version: input.version === undefined
                ? undefined
                : positiveInteger(input.version, 'version'),
            };
          },
          handle: async (_context, input) =>
            await this.logs(input.app, input.version),
        },

        stop: {
          description: 'Stop all containers for an app',
          scopes: ['runtime.admin'],
          schema: {
            type: 'object',
            properties: { app: { type: 'string' } },
            required: ['app'],
          },
          input: (value) => {
            const input = record(value);
            return { app: text(input.app, 'app', { max: 41 }) };
          },
          handle: async (_context, input) => await this.stop(input.app),
        },

        fork: {
          description:
            'Fork a version into a sandbox app with copied, empty or no data',
          scopes: ['runtime.admin'],
          schema: {
            type: 'object',
            properties: {
              app: { type: 'string' },
              name: { type: 'string' },
              fromVersion: { type: 'integer', minimum: 1 },
              data: {
                type: 'string',
                enum: ['copy', 'empty', 'none'],
              },
            },
            required: ['app', 'name'],
          },
          input: (value) => {
            const input = record(value);
            const data = input.data === undefined ? 'copy' : input.data;
            if (data !== 'copy' && data !== 'empty' && data !== 'none') {
              throw new Error('data must be copy, empty or none');
            }

            return {
              app: text(input.app, 'app', { max: 41 }),
              name: appName(input.name),
              fromVersion: input.fromVersion === undefined
                ? undefined
                : positiveInteger(input.fromVersion, 'fromVersion'),
              data: data as 'copy' | 'empty' | 'none',
            };
          },
          handle: async (_context, input) =>
            await this.fork(
              input.app,
              input.name,
              input.fromVersion,
              input.data,
            ),
        },
      },
    });
  }

  private async create(input: { name: string; prompt: string }) {
    if (await this.findApp(input.name)) {
      throw new RpcError(
        'conflict',
        `App "${input.name}" already exists; use iterate`,
      );
    }

    const result = await withKeyLock('atoms-runtime:apps', async () => {
      if (await this.findApp(input.name)) {
        throw new RpcError('conflict', `App "${input.name}" already exists`);
      }

      const now = new Date();
      const app = Object.assign(new RuntimeApp(), {
        name: input.name,
        description: input.prompt,
        latestVersion: 1,
        createdAt: now,
        updatedAt: now,
      });
      const version = this.newQueuedVersion(
        input.name,
        1,
        input.prompt,
      );

      await this.appCollection.save(app);
      await this.versionCollection.save(version);

      return { app, version };
    });

    await this.buildQueue.enqueue(
      'runtime-builds',
      {
        app: input.name,
        version: 1,
        prompt: input.prompt,
        mode: 'create',
      } satisfies BuildJob,
      {
        idempotencyKey: `create:${input.name}:1`,
        maxAttempts: 1,
      },
    );

    return {
      app: this.appSummary(result.app),
      version: this.versionSummary(result.version),
      status: 'queued',
    };
  }

  private async iterate(input: { app: string; prompt: string }) {
    const app = await this.requireApp(input.app);

    return await withKeyLock(`atoms-runtime:app:${input.app}`, async () => {
      const current = await this.requireVersion(app, app.latestVersion);

      if (current.status !== 'ready') {
        throw new RpcError(
          'conflict',
          `Version ${current.version} is ${current.status}; wait for it to become ready`,
        );
      }

      const next = app.latestVersion + 1;
      const version = this.newQueuedVersion(
        input.app,
        next,
        input.prompt,
        current.version,
      );

      await this.versionCollection.save(version);
      app.latestVersion = next;
      app.updatedAt = new Date();
      await this.appCollection.save(app);

      await this.buildQueue.enqueue(
        'runtime-builds',
        {
          app: input.app,
          version: next,
          prompt: input.prompt,
          mode: 'iterate',
          parentVersion: current.version,
        } satisfies BuildJob,
        {
          idempotencyKey: `iterate:${input.app}:${next}`,
          maxAttempts: 1,
        },
      );

      return {
        app: this.appSummary(app),
        version: this.versionSummary(version),
        status: 'queued',
      };
    });
  }

  private newQueuedVersion(
    app: string,
    version: number,
    prompt: string,
    parentVersion?: number,
  ): RuntimeAppVersion {
    return Object.assign(new RuntimeAppVersion(), {
      app,
      version,
      prompt,
      files: {},
      manifest: { description: prompt, methods: [] },
      atomsRef: this.deps.config.atomsRef,
      model: '',
      status: 'queued',
      parentVersion,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  }

  private async runBuild(job: BuildJob): Promise<void> {
    const app = await this.findApp(job.app);
    if (!app) return;

    const version = await this.versionCollection.find({
      where: (item) => item.app === job.app && item.version === job.version,
    });

    if (!version) return;

    try {
      version.status = 'building';
      version.error = undefined;
      version.updatedAt = new Date();
      await this.versionCollection.save(version);

      if (job.mode === 'promote') {
        if (job.sourceApp === undefined || job.sourceVersion === undefined) {
          throw new Error('promote job is missing source app/version');
        }

        const sourceApp = await this.requireApp(job.sourceApp);
        const sourceVersion = await this.requireVersion(
          sourceApp,
          job.sourceVersion,
        );

        version.files = { ...sourceVersion.files };
        version.manifest = {
          description: sourceVersion.manifest.description,
          methods: [...sourceVersion.manifest.methods],
        };
        version.model = sourceVersion.model;
        version.usage = sourceVersion.usage;
        version.atomsRef = sourceVersion.atomsRef;
        version.sourceApp = sourceApp.name;
        version.sourceVersion = sourceVersion.version;
        version.updatedAt = new Date();
        await this.versionCollection.save(version);
      } else {
        const previous = job.parentVersion === undefined
          ? undefined
          : await this.requireVersion(app, job.parentVersion);
        const generated = await this.generate(job.app, job.prompt, previous);

        version.files = generated.files;
        version.manifest = generated.manifest;
        version.model = generated.model;
        version.usage = generated.usage;
        version.atomsRef = this.deps.config.atomsRef;
        version.updatedAt = new Date();
        await this.versionCollection.save(version);
      }

      await this.buildVersion(version);
      await this.deployVersion(app, version, true);
    } catch (error) {
      version.status = 'failed';
      version.error = errorMessage(error);
      version.updatedAt = new Date();
      await this.versionCollection.save(version);
    }
  }

  private async generate(
    name: string,
    prompt: string,
    previous?: RuntimeAppVersion,
  ) {
    try {
      return await generateApp({
        name,
        request: prompt,
        atomsRef: this.deps.config.atomsRef,
        llm: this.deps.llm,
        maxRepairs: this.deps.config.maxRepairAttempts,
        previous: previous
          ? {
            mod: previous.files['mod.ts'] ?? '',
            readme: previous.files['README.md'] ?? '',
            manifest: previous.manifest,
          }
          : undefined,
      });
    } catch (error) {
      throw new RpcError(
        'internal',
        `App generation failed: ${errorMessage(error)}`,
      );
    }
  }

  private async buildVersion(version: RuntimeAppVersion): Promise<void> {
    if (version.status === 'ready' && version.image) return;

    version.status = 'building';
    version.error = undefined;
    version.updatedAt = new Date();
    await this.versionCollection.save(version);

    const directory =
      `${this.deps.config.dataDir}/builds/${version.app}/${version.version}`;
    const image = imageName(
      this.deps.config.container.imagePrefix,
      version.app,
      version.version,
    );

    try {
      await Deno.remove(directory, { recursive: true }).catch(() => {});
      await Deno.mkdir(directory, { recursive: true });

      for (const [name, content] of Object.entries(version.files)) {
        if (
          name.includes('..') || name.startsWith('/') ||
          name.includes('\\')
        ) {
          throw new Error(`Unsafe generated file path: ${name}`);
        }

        await Deno.writeTextFile(`${directory}/${name}`, content);
      }

      const check = await new Deno.Command(Deno.execPath(), {
        args: ['check', 'mod.ts'],
        cwd: directory,
        stdout: 'piped',
        stderr: 'piped',
      }).output();

      if (check.code !== 0) {
        throw new Error(
          `deno check failed:\n${
            new TextDecoder().decode(check.stderr).slice(-4000)
          }`,
        );
      }

      await withKeyLock('atoms-runtime:build', async () => {
        await this.deps.containers.build({ image, directory });
      });

      version.image = image;
      version.status = 'ready';
      version.updatedAt = new Date();
      await this.versionCollection.save(version);
    } catch (error) {
      version.status = 'failed';
      version.error = errorMessage(error);
      version.updatedAt = new Date();
      await this.versionCollection.save(version);
      throw new RpcError(
        'internal',
        `Build failed for ${version.app}@${version.version}: ${version.error}`,
      );
    }
  }

  private async deployVersion(
    app: RuntimeApp,
    version: RuntimeAppVersion,
    stopPrevious = true,
  ): Promise<RuntimeDeployment> {
    const previous = app.activeVersion === undefined
      ? null
      : await this.findRunningDeployment(app.name, app.activeVersion);

    if (!version.image) await this.buildVersion(version);

    const dataDir = `${this.deps.config.dataDir}/apps/${app.name}/data`;
    await Deno.mkdir(dataDir, { recursive: true });

    const name = containerName(
      this.deps.config.container.imagePrefix,
      app.name,
      version.version,
    );

    const running = await withKeyLock(
      'atoms-runtime:containers',
      async () =>
        await this.deps.containers.run({
          image: version.image!,
          name,
          dataDir,
          appPort: this.deps.config.container.appPort,
          memory: this.deps.config.container.memory,
          cpus: this.deps.config.container.cpus,
          env: {
            ATOMS_RUNTIME_URL: this.deps.config.container.runtimeUrl,
            ATOMS_SERVICE_TOKEN: this.deps.config.serviceToken,
          },
        }),
    );

    const deployment = Object.assign(new RuntimeDeployment(), {
      app: app.name,
      version: version.version,
      containerName: running.name,
      containerId: running.id,
      hostPort: running.hostPort,
      image: version.image!,
      status: 'starting',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await this.deploymentCollection.save(deployment);

    try {
      await waitForHealth(running.hostPort);
    } catch (error) {
      const logs = await this.deps.containers.logs(running.name, 80);
      await this.deps.containers.stop(running.name);
      deployment.status = 'failed';
      deployment.stoppedAt = new Date();
      deployment.updatedAt = new Date();
      await this.deploymentCollection.save(deployment);

      throw new RpcError(
        'internal',
        `Container failed health check: ${errorMessage(error)}\n${logs}`,
      );
    }

    deployment.status = 'running';
    deployment.updatedAt = new Date();
    await this.deploymentCollection.save(deployment);

    version.status = 'ready';
    version.error = undefined;
    version.updatedAt = new Date();
    await this.versionCollection.save(version);

    if (stopPrevious && previous && previous.containerName !== running.name) {
      await this.deps.containers.stop(previous.containerName);
      previous.status = 'stopped';
      previous.stoppedAt = new Date();
      previous.updatedAt = new Date();
      await this.deploymentCollection.save(previous);
    }

    app.activeVersion = version.version;
    app.updatedAt = new Date();
    await this.appCollection.save(app);

    return deployment;
  }

  private async call(input: {
    app: string;
    version?: number;
    method: string;
    args: unknown;
  }) {
    const app = await this.requireApp(input.app);
    const versionNumber = input.version ?? app.activeVersion;

    if (versionNumber === undefined) {
      throw new RpcError('conflict', `App "${app.name}" has no active version`);
    }

    const version = await this.requireVersion(app, versionNumber);
    let deployment = await this.findRunningDeployment(
      app.name,
      version.version,
    );

    if (!deployment) {
      deployment = await this.deployVersion(app, version, true);
    }

    const response = await this.fetchImpl(
      `http://127.0.0.1:${deployment.hostPort}/rpc`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(60_000),
        body: JSON.stringify({
          id: crypto.randomUUID(),
          service: 'app',
          method: input.method,
          args: input.args,
        }),
      },
    );

    const body = await response.json() as {
      ok?: boolean;
      result?: unknown;
      error?: { code?: string; message?: string; details?: unknown };
    };

    if (!body.ok) {
      const code = body.error?.code as RpcErrorCode | undefined;
      throw new RpcError(
        code ?? 'internal',
        body.error?.message ?? 'App call failed',
        body.error?.details,
      );
    }

    return {
      app: app.name,
      version: version.version,
      method: input.method,
      result: body.result,
    };
  }

  private async deploy(app: string, versionNumber: number) {
    const runtimeApp = await this.requireApp(app);
    const version = await this.requireVersion(runtimeApp, versionNumber);
    const deployment = await this.deployVersion(runtimeApp, version, true);

    return {
      app: this.appSummary(runtimeApp),
      version: this.versionSummary(version),
      deployment: this.deploymentSummary(deployment),
    };
  }

  private async rollback(app: string) {
    const runtimeApp = await this.requireApp(app);
    const active = runtimeApp.activeVersion;

    if (active === undefined) {
      throw new RpcError('conflict', 'App has no active version');
    }

    const candidates = (await this.versions(app))
      .filter((version) =>
        version.version < active &&
        version.status === 'ready'
      )
      .sort((a, b) => b.version - a.version);

    const previous = candidates[0];
    if (!previous) {
      throw new RpcError(
        'conflict',
        'No previous ready version to roll back to',
      );
    }

    return await this.deploy(app, previous.version);
  }

  private async get(name: string) {
    const app = await this.requireApp(name);
    const versions = await this.versions(name);
    const active = app.activeVersion === undefined
      ? null
      : await this.findRunningDeployment(name, app.activeVersion);

    return {
      app: this.appSummary(app),
      versions,
      activeDeployment: active ? this.deploymentSummary(active) : null,
    };
  }

  private async list() {
    return (await this.appCollection.list({
      orderBy: (app) => app.createdAt,
    })).map((app) => this.appSummary(app));
  }

  private async usage(name?: string) {
    const apps = name
      ? [await this.requireApp(name)]
      : await this.appCollection.list({
        orderBy: (app) => app.createdAt,
      });

    const rows = [];

    for (const app of apps) {
      const versions = await this.versionCollection.list({
        where: (version) => version.app === app.name,
        orderBy: (version) => version.version,
      });
      const methods = new Set<string>();
      let promptTokens = 0;
      let completionTokens = 0;
      let totalTokens = 0;
      let cost = 0;

      for (const version of versions) {
        for (const method of version.manifest.methods) methods.add(method);
        promptTokens += version.usage?.promptTokens ?? 0;
        completionTokens += version.usage?.completionTokens ?? 0;
        totalTokens += version.usage?.totalTokens ?? 0;
        cost += version.usage?.cost ?? 0;
      }

      rows.push({
        app: app.name,
        versions: versions.length,
        readyVersions: versions.filter((version) =>
          version.status === 'ready'
        ).length,
        interfaces: [...methods],
        interfaceCount: methods.size,
        promptTokens,
        completionTokens,
        totalTokens,
        costUsd: Number(cost.toFixed(6)),
      });
    }

    return {
      apps: rows,
      total: {
        apps: rows.length,
        versions: rows.reduce((sum, row) => sum + row.versions, 0),
        interfaces: [...new Set(rows.flatMap((row) => row.interfaces))],
        totalTokens: rows.reduce((sum, row) => sum + row.totalTokens, 0),
        costUsd: Number(
          rows.reduce((sum, row) => sum + row.costUsd, 0).toFixed(6),
        ),
      },
    };
  }

  private async versions(name: string) {
    await this.requireApp(name);
    const versions = await this.versionCollection.list({
      where: (version) => version.app === name,
      orderBy: (version) => version.version,
    });

    return versions.map((version) => this.versionSummary(version));
  }

  private async version(
    name: string,
    versionNumber: number,
    includeFiles: boolean,
  ) {
    const app = await this.requireApp(name);
    const version = await this.requireVersion(app, versionNumber);
    const deployment = await this.findLatestDeployment(name, versionNumber);

    return {
      ...this.versionSummary(version),
      ready: version.status === 'ready',
      deployed: deployment?.status === 'running',
      active: app.activeVersion === versionNumber,
      deployment: deployment ? this.deploymentSummary(deployment) : null,
      ...(includeFiles ? { files: version.files } : {}),
    };
  }

  async download(name: string): Promise<{
    filename: string;
    bytes: ArrayBuffer;
  }> {
    const app = await this.requireApp(name);
    const versions = await this.versionCollection.list({
      where: (version) => version.app === name,
      orderBy: (version) => version.version,
    });
    const deployments = await this.deploymentCollection.list({
      where: (deployment) => deployment.app === name,
      orderBy: (deployment) => deployment.createdAt,
    });

    const downloads = `${this.deps.config.dataDir}/downloads`;
    await Deno.mkdir(downloads, { recursive: true });

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const bundle = `${downloads}/${name}-${stamp}`;
    const zipPath = `${bundle}.zip`;

    try {
      await Deno.remove(bundle, { recursive: true }).catch(() => {});
      await Deno.mkdir(`${bundle}/versions`, { recursive: true });

      await writeJson(`${bundle}/app.json`, this.appSummary(app));
      await writeJson(
        `${bundle}/versions.json`,
        versions.map((version) => this.versionSummary(version)),
      );
      await writeJson(
        `${bundle}/deployments.json`,
        deployments.map((deployment) => this.deploymentSummary(deployment)),
      );

      for (const version of versions) {
        const directory = `${bundle}/versions/v${version.version}`;
        await Deno.mkdir(directory, { recursive: true });

        for (const [file, content] of Object.entries(version.files)) {
          if (
            file.includes('..') || file.startsWith('/') || file.includes('\\')
          ) {
            continue;
          }

          await Deno.writeTextFile(`${directory}/${file}`, content);
        }

        await writeJson(`${directory}/version.json`, {
          ...this.versionSummary(version),
          prompt: version.prompt,
        });
      }

      const appData = `${this.deps.config.dataDir}/apps/${name}/data`;
      try {
        await Deno.stat(appData);
        const copy = await new Deno.Command('cp', {
          args: ['-R', appData, `${bundle}/app-data`],
          stdout: 'piped',
          stderr: 'piped',
        }).output();

        if (copy.code !== 0) {
          throw new Error(
            `copy failed: ${
              new TextDecoder().decode(copy.stderr).slice(-2000)
            }`,
          );
        }
      } catch (error) {
        if (!(error instanceof Deno.errors.NotFound)) throw error;
      }

      await Deno.writeTextFile(
        `${bundle}/README.txt`,
        `atoms-runtime debug bundle for "${name}"\n` +
          `created: ${new Date().toISOString()}\n\n` +
          `app.json           app metadata\n` +
          `versions.json      version metadata\n` +
          `deployments.json   container history\n` +
          `versions/vN/       generated source per version\n` +
          `app-data/          /data volume of the app\n`,
      );

      const result = await new Deno.Command('zip', {
        args: ['-r', '-q', zipPath, '.'],
        cwd: bundle,
        stdout: 'piped',
        stderr: 'piped',
      }).output();

      if (result.code !== 0) {
        throw new Error(
          `zip failed: ${new TextDecoder().decode(result.stderr).slice(-2000)}`,
        );
      }

      const file = await Deno.readFile(zipPath);
      const bytes = new Uint8Array(file.length);
      bytes.set(file);

      return {
        filename: `${name}-bundle.zip`,
        bytes: bytes.buffer,
      };
    } finally {
      await Deno.remove(bundle, { recursive: true }).catch(() => {});
      await Deno.remove(zipPath).catch(() => {});
    }
  }

  private async logs(name: string, versionNumber?: number) {
    const app = await this.requireApp(name);
    const targetVersion = versionNumber ?? app.activeVersion;

    if (targetVersion === undefined) {
      throw new RpcError('conflict', 'App has no active version');
    }

    const deployment = await this.findRunningDeployment(name, targetVersion) ??
      await this.findLatestDeployment(name, targetVersion);

    if (!deployment) {
      throw new RpcError('not_found', 'No deployment found for that version');
    }

    return {
      app: name,
      version: targetVersion,
      container: deployment.containerName,
      logs: await this.deps.containers.logs(deployment.containerName),
    };
  }

  private async stop(name: string) {
    const app = await this.requireApp(name);
    const running = await this.deploymentCollection.list({
      where: (deployment) =>
        deployment.app === name && deployment.status === 'running',
    });

    for (const deployment of running) {
      await this.deps.containers.stop(deployment.containerName);
      deployment.status = 'stopped';
      deployment.stoppedAt = new Date();
      deployment.updatedAt = new Date();
      await this.deploymentCollection.save(deployment);
    }

    app.activeVersion = undefined;
    app.updatedAt = new Date();
    await this.appCollection.save(app);

    return { app: name, stopped: running.length };
  }

  private async fork(
    name: string,
    newName: string,
    fromVersion?: number,
    data: 'copy' | 'empty' | 'none' = 'copy',
  ) {
    const source = await this.requireApp(name);
    const baseVersion = fromVersion ?? source.activeVersion ??
      source.latestVersion;

    if (baseVersion < 1 || baseVersion > source.latestVersion) {
      throw new RpcError(
        'not_found',
        `Version ${baseVersion} of "${source.name}" not found`,
      );
    }

    return await withKeyLock('atoms-runtime:apps', async () => {
      if (await this.findApp(newName)) {
        throw new RpcError('conflict', `App "${newName}" already exists`);
      }

      const sourceVersions = await this.versionCollection.list({
        where: (version) =>
          version.app === source.name && version.version <= baseVersion,
        orderBy: (version) => version.version,
      });

      const now = new Date();
      const app = Object.assign(new RuntimeApp(), {
        name: newName,
        description: source.description,
        latestVersion: baseVersion,
        forkedFrom: source.name,
        sourceVersion: baseVersion,
        dataMode: data,
        createdAt: now,
        updatedAt: now,
      });
      await this.appCollection.save(app);

      for (const sourceVersion of sourceVersions) {
        const copy = Object.assign(new RuntimeAppVersion(), {
          app: newName,
          version: sourceVersion.version,
          prompt: sourceVersion.prompt,
          files: { ...sourceVersion.files },
          manifest: {
            description: sourceVersion.manifest.description,
            methods: [...sourceVersion.manifest.methods],
          },
          atomsRef: sourceVersion.atomsRef,
          model: sourceVersion.model,
          status: sourceVersion.status,
          image: undefined,
          error: sourceVersion.error,
          parentVersion: sourceVersion.parentVersion,
          sourceApp: sourceVersion.sourceApp,
          sourceVersion: sourceVersion.sourceVersion,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        await this.versionCollection.save(copy);
      }

      if (data === 'copy') {
        await this.copyAppData(source.name, newName);
      } else if (data === 'empty') {
        await Deno.mkdir(
          `${this.deps.config.dataDir}/apps/${newName}/data`,
          { recursive: true },
        );
      }

      return {
        app: this.appSummary(app),
        versions: sourceVersions.length,
        data,
      };
    });
  }

  private async promote(
    appName: string,
    forkName: string,
    versionNumber?: number,
  ) {
    const target = await this.requireApp(appName);
    const fork = await this.requireApp(forkName);

    if (!fork.forkedFrom) {
      throw new RpcError('conflict', `"${forkName}" is not a fork`);
    }
    if (forkName === appName) {
      throw new RpcError('conflict', 'Cannot promote an app into itself');
    }
    if (
      fork.sourceVersion !== undefined &&
      target.latestVersion !== fork.sourceVersion
    ) {
      throw new RpcError(
        'conflict',
        `Fork base is v${fork.sourceVersion}, but "${appName}" is at v${target.latestVersion}. ` +
          `Re-fork from the current version before promoting.`,
      );
    }

    const sourceVersionNumber = versionNumber ?? fork.latestVersion;
    const sourceVersion = await this.requireVersion(
      fork,
      sourceVersionNumber,
    );

    return await withKeyLock(`atoms-runtime:app:${appName}`, async () => {
      const current = await this.requireApp(appName);
      const next = current.latestVersion + 1;
      const version = this.newQueuedVersion(
        appName,
        next,
        sourceVersion.prompt,
        current.latestVersion,
      );

      version.files = { ...sourceVersion.files };
      version.manifest = {
        description: sourceVersion.manifest.description,
        methods: [...sourceVersion.manifest.methods],
      };
      version.model = sourceVersion.model;
      version.usage = sourceVersion.usage;
      version.atomsRef = sourceVersion.atomsRef;
      version.sourceApp = forkName;
      version.sourceVersion = sourceVersion.version;
      version.updatedAt = new Date();

      await this.versionCollection.save(version);
      current.latestVersion = next;
      current.updatedAt = new Date();
      await this.appCollection.save(current);

      await this.buildQueue.enqueue(
        'runtime-builds',
        {
          app: appName,
          version: next,
          prompt: sourceVersion.prompt,
          mode: 'promote',
          parentVersion: current.latestVersion,
          sourceApp: forkName,
          sourceVersion: sourceVersion.version,
        } satisfies BuildJob,
        {
          idempotencyKey: `promote:${appName}:${next}`,
          maxAttempts: 1,
        },
      );

      return {
        app: this.appSummary(current),
        version: this.versionSummary(version),
        source: { app: forkName, version: sourceVersion.version },
        status: 'queued',
      };
    });
  }

  private async copyAppData(from: string, to: string): Promise<void> {
    const source = `${this.deps.config.dataDir}/apps/${from}/data`;
    const target = `${this.deps.config.dataDir}/apps/${to}/data`;

    await Deno.mkdir(`${this.deps.config.dataDir}/apps/${to}`, {
      recursive: true,
    });

    try {
      await Deno.stat(source);
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) {
        await Deno.mkdir(target, { recursive: true });
        return;
      }
      throw error;
    }

    await Deno.remove(target, { recursive: true }).catch(() => {});
    await Deno.mkdir(target, { recursive: true });

    const result = await new Deno.Command('cp', {
      args: ['-R', `${source}/.`, target],
      stdout: 'piped',
      stderr: 'piped',
    }).output();

    if (result.code !== 0) {
      throw new RpcError(
        'internal',
        `Data copy failed: ${
          new TextDecoder().decode(result.stderr).slice(-2000)
        }`,
      );
    }
  }

  private appSummary(app: RuntimeApp) {
    return {
      name: app.name,
      description: app.description,
      latestVersion: app.latestVersion,
      activeVersion: app.activeVersion,
      forkedFrom: app.forkedFrom,
      sourceVersion: app.sourceVersion,
      dataMode: app.dataMode,
      createdAt: app.createdAt,
      updatedAt: app.updatedAt,
    };
  }

  private versionSummary(version: RuntimeAppVersion) {
    return {
      version: version.version,
      status: version.status,
      manifest: version.manifest,
      image: version.image,
      error: version.error,
      parentVersion: version.parentVersion,
      sourceApp: version.sourceApp,
      sourceVersion: version.sourceVersion,
      atomsRef: version.atomsRef,
      model: version.model,
      usage: version.usage,
      createdAt: version.createdAt,
      updatedAt: version.updatedAt,
    };
  }

  private deploymentSummary(deployment: RuntimeDeployment) {
    return {
      version: deployment.version,
      containerName: deployment.containerName,
      hostPort: deployment.hostPort,
      image: deployment.image,
      status: deployment.status,
      createdAt: deployment.createdAt,
      stoppedAt: deployment.stoppedAt,
    };
  }

  private async findApp(name: string): Promise<RuntimeApp | null> {
    return await this.appCollection.find({ where: (app) => app.name === name });
  }

  private async requireApp(name: string): Promise<RuntimeApp> {
    const app = await this.findApp(name);
    if (!app) throw new RpcError('not_found', `App "${name}" not found`);
    return app;
  }

  private async requireVersion(
    app: RuntimeApp,
    versionNumber: number,
  ): Promise<RuntimeAppVersion> {
    const version = await this.versionCollection.find({
      where: (item) => item.app === app.name && item.version === versionNumber,
    });

    if (!version) {
      throw new RpcError(
        'not_found',
        `Version ${versionNumber} of "${app.name}" not found`,
      );
    }

    return version;
  }

  private async findRunningDeployment(
    app: string,
    version: number,
  ): Promise<RuntimeDeployment | null> {
    return await this.deploymentCollection.find({
      where: (deployment) =>
        deployment.app === app &&
        deployment.version === version &&
        deployment.status === 'running',
      orderBy: (deployment) => deployment.createdAt,
      order: 'desc',
    });
  }

  private async findLatestDeployment(
    app: string,
    version: number,
  ): Promise<RuntimeDeployment | null> {
    return await this.deploymentCollection.find({
      where: (deployment) =>
        deployment.app === app && deployment.version === version,
      orderBy: (deployment) => deployment.createdAt,
      order: 'desc',
    });
  }
}

export function createRuntimeService(
  deps: RuntimeServiceDeps,
): RuntimeService {
  return new RuntimeService(deps);
}
