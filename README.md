# atoms-runtime

Generate small Deno apps with an LLM, version them, build them with
Podman/Docker and run each version in an isolated container. The apps use only
[`atoms`](https://github.com/worotyns/atoms) for persistence and HTTP/RPC.

The control plane is an HTTP server. The `Taskfile.yml` wraps the curl calls;
raw JSON-RPC is still available. A small landing page lives in `site/`.

## Requirements

- Deno 2.x
- Podman or Docker
- OpenRouter API key

On macOS with Podman:

```sh
podman machine start
```

## Setup

```sh
cp .env.example .env
# edit .env, set OPENROUTER_API_KEY and ATOMS_RUNTIME_TOKEN
deno task dev
```

The server listens on `http://127.0.0.1:8787`.

## Taskfile = the CLI

The Taskfile wraps the curl calls:

```sh
task --list

task create NAME=taxcalc PROMPT="Tax calculator for Poland. calculateNet takes net cents and 23/8 percent, calculateGross does the reverse."
task wait APP=taxcalc VERSION=1
task call APP=taxcalc METHOD=calculateNet ARGS='{"netCents":200000,"rate":23}'
```

`create` and `iterate` are **asynchronous**: they return immediately with
`status: "queued"`. Poll a version with `task wait` (or `task version`) and call
it only after `ready + deployed + active` are true.

Raw RPC is still available:

```sh
task rpc METHOD=create ARGS='{"name":"taxcalc","prompt":"..."}'
```

## Create an app

```sh
curl -s http://127.0.0.1:8787/rpc \
  -H "authorization: Bearer $ATOMS_RUNTIME_TOKEN" \
  -H "content-type: application/json" \
  -d '{
    "service": "runtime",
    "method": "create",
    "args": {
      "name": "taxcalc",
      "prompt": "Tax calculator for Poland. A method calculateNet takes net cents and a VAT rate of 23 or 8 and returns gross cents. A method calculateGross takes gross cents and the same rates and returns net cents. Validate the rate."
    }
  }' | jq
```

The response is `{ app, version, status: "queued" }`. The build worker does LLM
generation, `deno check`, Podman build, health check and deploy.

## Iterate

```sh
curl -s http://127.0.0.1:8787/rpc \
  -H "authorization: Bearer $ATOMS_RUNTIME_TOKEN" \
  -H "content-type: application/json" \
  -d '{
    "service": "runtime",
    "method": "iterate",
    "args": {
      "app": "taxcalc",
      "prompt": "Keep the methods. Add a 5% VAT rate and return a breakdown with net, vat and gross."
    }
  }' | jq
```

This queues version 2. The previous version must be `ready`. Version 1 stays
callable; v2 becomes active only after a successful health check.

## Call

```sh
curl -s http://127.0.0.1:8787/rpc \
  -H "authorization: Bearer $ATOMS_RUNTIME_TOKEN" \
  -H "content-type: application/json" \
  -d '{
    "service": "runtime",
    "method": "call",
    "args": {
      "app": "taxcalc",
      "version": 1,
      "method": "calculateNet",
      "args": { "netCents": 200000, "rate": 23 }
    }
  }' | jq
```

If `version` is omitted, the active version is used.

## Versions and deployments

```sh
# app + version statuses + active deployment
task app APP=taxcalc

# version metadata
task versions APP=taxcalc

# status of one version (ready/deployed/active)
task version APP=taxcalc VERSION=2

# source files of a version
task version APP=taxcalc VERSION=2 FILES=true

# wait until a version is ready, deployed and active
task wait APP=taxcalc VERSION=2

# deploy a specific version
task deploy APP=taxcalc VERSION=1

# previous ready version
task rollback APP=taxcalc

# fork
task fork APP=taxcalc NEW=taxcalc-eu

# logs / stop
task logs APP=taxcalc
task stop APP=taxcalc
```

## Download a debug bundle

```sh
task download APP=taxcalc
# or
task download APP=taxcalc OUT=/tmp/taxcalc-debug.zip
```

The zip contains `app.json`, `versions.json`, `deployments.json`, every
`versions/vN/` source bundle and the app’s `/data` volume under `app-data/`.

## Cost and interfaces

```sh
task usage
task usage ARGS='{"app":"taxcalc"}'
```

Each version stores OpenRouter token usage and USD cost. `usage` aggregates
cost, tokens, version count and generated method names (`interfaces`) per app.

## What is generated

The runtime generates and stores:

```text
mod.ts        app code
README.md     usage
deno.json     pinned atoms import map
Dockerfile    deno container
```

`mod.ts` must:

- import only from `atoms`, `atoms/app`, `atoms/stream`,
- create a store with `createFs('/data')`,
- define one service named `app`,
- expose `createHttpHandler` and `Deno.serve`,
- avoid `fetch`, `eval`, `Function`, `Deno.Command`, direct file APIs, etc.

This is enforced by a validator, not just the system prompt. Invalid output is
sent back to the model for repair, up to `MAX_REPAIR_ATTEMPTS`.

The container runs with a narrow Deno permission set:

```text
--allow-net=0.0.0.0:8000
--allow-read=/data
--allow-write=/data
--cached-only
```

No `--allow-run`, no `--allow-env`, no external fetch.

## Data layout

```text
data/
  control/                  runtime atoms: apps, versions, deployments
  apps/<app>/data/          /data volume for the app container
  builds/<app>/<version>/   materialized build context
```

Each app gets its own data volume. Forking copies app versions, not app data.

## Pinned atoms

The runtime and every generated app pin a concrete atoms commit:

```text
https://raw.githubusercontent.com/worotyns/atoms/<SHA>/mod.ts
```

Do not use `main` at runtime. Bump `ATOMS_REF` for new apps only; old versions
keep their old ref. If a change is needed in atoms, commit/push it there and
then update `ATOMS_REF` here.

## Local Podman notes

- The default Podman machine has 2 GB RAM. The runtime limits each app to `256m`
  and `0.5` CPU; only active versions run.
- Images are named `<APP_IMAGE_PREFIX>-<app>-<version>`.
- Containers are named `<prefix>-<app>-<version>-<random>`.
- Old images are kept for rollback; clean them manually if disk matters.

## HTTP routes

The control plane itself uses the atoms HTTP adapter:

```text
GET  /health
GET  /
POST /rpc
POST /mcp
```

All `/rpc` methods require `Authorization: Bearer $ATOMS_RUNTIME_TOKEN`. The
generated app containers are not exposed publicly; the control plane proxies
calls to them.

## Tests

```sh
deno task test
```

The tests cover the import/API validator, LLM output parsing/repair, and the
runtime service with a fake container runtime and a local health/RPC server.

The end-to-end real-use-case test is in `real-use-case-test/`:

```sh
./real-use-case-test/step01.sh   # create billing API
./real-use-case-test/step02.sh   # 100 writes + history/pagination checks
./real-use-case-test/step03.sh   # iterate: add 0.0001 PLN/unit costs
./real-use-case-test/step04.sh   # 100 more writes + cost checks
./real-use-case-test/step05.sh   # download bundle and inspect source/data
```
