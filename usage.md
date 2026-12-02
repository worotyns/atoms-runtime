# Usage

## Start

```sh
cp .env.example .env
# edit OPENROUTER_API_KEY and ATOMS_RUNTIME_TOKEN
podman machine start
deno task dev
```

Control plane: `http://127.0.0.1:8787`.

## Taskfile

`task --list` is the CLI.

```sh
task create  NAME=taxcalc PROMPT="..."
task wait    APP=taxcalc VERSION=1
task call    APP=taxcalc METHOD=calculateNet ARGS='{"netCents":200000,"rate":23}'

task iterate APP=taxcalc PROMPT="Add 8% for building materials"
task wait    APP=taxcalc VERSION=2
task switch  APP=taxcalc VERSION=2

task app      APP=taxcalc
task versions APP=taxcalc
task version  APP=taxcalc VERSION=2
task usage
task logs     APP=taxcalc
task download APP=taxcalc
```

Raw RPC:

```sh
task rpc METHOD=list ARGS='{}'
task rpc METHOD=version ARGS='{"app":"taxcalc","version":1}'
```

## Statuses

A version is usable only when:

```text
status == "ready" && deployed == true && active == true
```

`task wait` checks all three. A failed version returns the build/check error.

## Create / iterate

`create` and `iterate` return immediately with `status: "queued"`.

```json
{
  "app": { "name": "taxcalc", "latestVersion": 2 },
  "version": { "version": 2, "status": "queued" },
  "status": "queued"
}
```

The queue worker generates, typechecks, builds, deploys and health-checks. Only
one build runs at a time.

## Call

```sh
task call APP=taxcalc METHOD=calculateNet ARGS='{"netCents":200000,"rate":23}'
```

The runtime proxies to the active version’s container `/rpc` endpoint. The
generated app uses a single service named `app`; the method name is yours.

## Forks and promotion

Fork for experiments:

```sh
task fork APP=taxcalc NAME=taxcalc-v2 FROM=1 DATA=copy
task iterate APP=taxcalc-v2 PROMPT="..."
task wait APP=taxcalc-v2 VERSION=2
```

- `DATA=copy` copies the current app data at fork time.
- `DATA=empty` starts with an empty data directory.
- `DATA=none` starts with no directory.

Promote code only:

```sh
task promote APP=taxcalc FORK=taxcalc-v2
task wait APP=taxcalc VERSION=2
task switch APP=taxcalc VERSION=2
```

`promote` rejects a fork whose base is older than the main app’s latest version.
Re-fork from the current version instead of clobbering newer production code.

## Data semantics

Versions of the same app share `/data`. A fork has a separate data root.
Promotion does not copy fork data back to the main app.

```text
main:        data/apps/taxcalc/data
fork:        data/apps/taxcalc-v2/data
```

For a production test on live data, re-clone before the final test or freeze
writes for the snapshot. A copy is a point-in-time snapshot, not live sync.

## Download

```sh
task download APP=billing-api
task download APP=billing-api OUT=/tmp/billing.zip
```

Contents:

```text
app.json
versions.json
deployments.json
versions/vN/         mod.ts, README.md, deno.json, Dockerfile, version.json
app-data/            the app /data volume
README.txt
```

Use this for debugging, source review, or migrating an app.

## Usage and costs

```sh
task usage
task usage ARGS='{"app":"billing-api"}'
```

Returns per-app version count, generated method names (`interfaces`), token
usage and OpenRouter cost in USD. Usage is stored on each `RuntimeAppVersion`.

## Services talking

Generated apps can call each other:

```ts
import { callService } from 'atoms/service';

const session = await callService('auth-service3', 'validate', { token });
```

The runtime injects `ATOMS_RUNTIME_URL` and `ATOMS_SERVICE_TOKEN` into each
container. The service token can only call `runtime.invoke`, not deploy or
manage apps. For Podman, set:

```text
HOSTNAME=0.0.0.0
CONTAINER_RUNTIME_URL=http://host.containers.internal:8787
```

The three-service demo is at <http://127.0.0.1:8787/demo>:

```text
users-service2 -> auth-service3 -> resources-service
```

See [`demo/README.md`](./demo/README.md).

## Environment

```text
ATOMS_RUNTIME_TOKEN   admin bearer token for /rpc and /download
ATOMS_SERVICE_TOKEN   app-to-app invoke-only token
HOSTNAME              0.0.0.0 for Podman service calls, otherwise 127.0.0.1
PORT                  control plane port, default 8787
CONTAINER_RUNTIME_URL control-plane URL visible from containers
DATA_DIR              control and app data root, default ./data
OPENROUTER_API_KEY    LLM key
LLM_MODEL             default deepseek/deepseek-v4.1-flash
LLM_MAX_TOKENS        default 32000
CONTAINER_RUNTIME     podman or docker
APP_MEMORY            container memory, default 256m
APP_CPUS              container CPUs, default 0.5
ATOMS_REF             pinned worotyns/atoms commit
```

## Troubleshooting

- `Container runtime "podman" is not available` -> `podman machine start`.
- Build fails with `deno check` -> inspect `task version` error; the generated
  code is intentionally rejected before the image build.
- `wait` times out -> `task logs`, `task version`, `task download`.
- Port/lookup errors -> check `podman ps` and `podman port`.
- Old images use disk -> `podman images` and clean unused tags.

## Security notes

- Bind the control plane to `127.0.0.1`.
- Do not expose the Podman socket to generated apps.
- Treat generated code as untrusted until reviewed.
- The validator blocks foreign imports and dangerous host APIs, but is not a
  formal sandbox proof.
- Use object-store versioning/backups for production data.
