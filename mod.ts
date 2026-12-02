import { createFs } from 'atoms';
import { createHttpHandler } from 'atoms/app';
import { loadConfig } from './src/config.ts';
import { OpenRouterClient } from './src/generator/llm.ts';
import { createContainerRuntime } from './src/runtime/podman.ts';
import { createRuntimeService } from './src/services/runtime.ts';

const config = loadConfig();
await Deno.mkdir(config.dataDir, { recursive: true });

const containers = createContainerRuntime(config.container.runtime);
if (!(await containers.available())) {
  throw new Error(
    `Container runtime "${config.container.runtime}" is not available. ` +
      `Start it first (for podman: podman machine start).`,
  );
}

const store = createFs(`${config.dataDir}/control`);
const llm = new OpenRouterClient(config.llm);
const runtime = createRuntimeService({
  store,
  llm,
  containers,
  config,
});
runtime.start();

const atomsHandler = createHttpHandler({
  services: [runtime.definition()],
  auth: {
    secret: config.token,
    allowOrigins: [
      'http://127.0.0.1:8787',
      'http://localhost:8787',
      'http://127.0.0.1:8080',
      'http://localhost:8080',
    ],
    context: (request) => {
      const authorization = request.headers.get('authorization');

      if (authorization === `Bearer ${config.token}`) {
        return { actor: 'local', scopes: ['runtime.admin'] };
      }
      if (authorization === `Bearer ${config.serviceToken}`) {
        return { actor: 'service', scopes: ['runtime.invoke'] };
      }

      return null;
    },
  },
});

const handler = async (request: Request): Promise<Response> => {
  const url = new URL(request.url);

  if (
    request.method === 'GET' &&
    (url.pathname === '/demo' || url.pathname === '/demo/')
  ) {
    const html = await Deno.readTextFile(
      new URL('./demo/index.html', import.meta.url),
    );

    return new Response(html, {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  }

  const downloadMatch = url.pathname.match(
    /^\/apps\/([a-z][a-z0-9-]*)\/download$/,
  );

  if (downloadMatch && request.method === 'GET') {
    if (request.headers.get('authorization') !== `Bearer ${config.token}`) {
      return Response.json({ ok: false, error: 'unauthorized' }, {
        status: 401,
      });
    }

    try {
      const file = await runtime.download(downloadMatch[1]);
      return new Response(file.bytes, {
        headers: {
          'content-type': 'application/zip',
          'content-disposition': `attachment; filename="${file.filename}"`,
        },
      });
    } catch (error) {
      return Response.json({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }, { status: 404 });
    }
  }

  return await atomsHandler(request);
};

const server = Deno.serve(
  {
    hostname: config.hostname,
    port: config.port,
    onListen: ({ hostname, port }) => {
      console.log(`atoms-runtime listening on http://${hostname}:${port}`);
      console.log(`data: ${config.dataDir}`);
      console.log(`container runtime: ${config.container.runtime}`);
      console.log(`model: ${config.llm.model}`);
      console.log('auth: Authorization: Bearer $ATOMS_RUNTIME_TOKEN');
    },
  },
  handler,
);

await server.finished;
