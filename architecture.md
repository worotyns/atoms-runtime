# Architecture

atoms-runtime is a small control plane around three ideas:

1. **A generated app is source code**, not a running prompt.
2. **A version is immutable**; deploying is a container swap.
3. **Data is atoms on disk/object storage**, not a managed database.

```text
                     +----------------------+
curl / task  ------> |  HTTP control plane  |
                     |  /rpc  /mcp  /health |
                     +----------+-----------+
                                |
               +----------------+----------------+
               |                                 |
      +--------v--------+               +--------v--------+
      |  build queue    |               |  atoms store    |
      |  atoms/stream   |               |  control data   |
      +--------+--------+               +-----------------+
               |
      +--------v--------+
      |  Podman / Docker |
      |  app container   |
      |  Deno + /data    |
      +------------------+
```

## Components

### Control plane

`mod.ts` exposes the atoms HTTP adapter:

```text
GET  /health
GET  /
POST /rpc
POST /mcp
GET  /apps/:app/download
```

All `/rpc` calls use a bearer token. The generated containers are not exposed
directly; calls are proxied.

### Generator

`src/generator/`:

- `prompt.ts` — system prompt and AppSpec rules,
- `llm.ts` — OpenRouter/OpenAI-compatible client and JSON parser,
- `validate.ts` — import/API/contract validator,
- `generate.ts` — repair loop,
- `templates.ts` — deterministic `deno.json` and `Dockerfile`.

The model only writes `mod.ts` and `README.md`. `deno.json` and `Dockerfile` are
runtime-owned. This keeps dependency and container policy out of the LLM.

### Build queue

`create`/`iterate`/`promote` create a version atom and enqueue a `BuildJob` in
`atoms/stream`. A single worker: generates (unless promote), runs `deno check`,
builds the image, starts the container, health-checks it, then marks the version
ready.

### Container runtime

`src/runtime/podman.ts` wraps `podman` or `docker`:

- build image,
- run with memory/CPU limits, no-new-privileges, cap-drop ALL,
- publish a random loopback port,
- health check,
- stop old version after the new one is healthy,
- logs.

### Service-to-service calls

Generated apps can import `callService` from `atoms/service`. The runtime
injects:

```text
ATOMS_RUNTIME_URL=http://host.containers.internal:8787
ATOMS_SERVICE_TOKEN=...
```

The service token grants only `runtime.invoke`, which can call an app method but
cannot create/deploy apps. The container gets network permission only for its
own port and the control-plane host. The control plane must bind to `0.0.0.0`
for Podman containers to reach it.

### Data

```text
data/
  control/                    runtime atoms
  apps/<app>/data/            app /data volume
  builds/<app>/<version>/     materialized build context
  downloads/                  temporary zip staging
```

The generated app always uses `createFs('/data')`. Mount that path on local
disk, S3FS, TigrisFS, or a mirrored driver. The runtime does not care.

## Version lifecycle

```text
queued -> building -> ready -> deployed -> active
   |          |
   +---------> failed
```

- `ready` means the image is built and typechecked.
- `deployed` means a container is running and healthy.
- `active` means this version is the app’s current version.
- The previous version is stopped only after the new one passes health.

`switch` deploys a chosen version. `rollback` deploys the previous ready
version. Old images stay for rollback.

## Forks and data

A fork is another app with its own data root and a lineage pointer.

```text
APP=taxcalc v1
  fork -> taxcalc-v2  (data: copy | empty | none)
  iterate taxcalc-v2  -> v2
  promote taxcalc FROM taxcalc-v2 -> taxcalc v2
```

- `data: copy` snapshots the source `/data` at fork time.
- `data: empty` creates an empty data root.
- `data: none` leaves it absent until the first deploy.
- `promote` copies **code only** into the main app as the next version.
- If the main app advanced past the fork base, promote is rejected; re-fork.

Data is not forked per version. Versions in the same app share the same `/data`.
This is deliberate: code is immutable, data is mutable, promotion is explicit.

## Failure modes

- LLM output invalid -> validator repair loop, then version `failed`.
- TypeScript errors -> `deno check` fails before image build.
- Image build fails -> version `failed`, no container started.
- Health check fails -> container stopped, deployment `failed`, old version
  remains active.
- Podman unavailable -> control plane refuses to start.
- Snapshot/copy during writes -> not atomic; use object-store snapshots or a
  short write freeze.

## Scaling notes

This is a small-app runtime, not a general database:

- `list()` scans a collection; generated apps are encouraged to keep write paths
  bounded.
- Build worker is serialized by a queue in one process.
- Multi-process deployments need conditional writes/distributed locks for claims
  and promotions.
- S3FS/TigrisFS is fine for small data; measure `list` and `get` latency before
  putting hot loops on it.
