# atoms-runtime

**A self-hosted runtime for small internal apps, helpers and APIs.**

Describe the app. It gets generated as a single Deno service that uses only
[`atoms`](https://github.com/worotyns/atoms), built into a container, versioned,
health-checked and exposed over HTTP/MCP. No SQL, no ORM, no UI builder.

```text
natural language
      |
      v
 generated mod.ts  ->  deno check  ->  Podman image  ->  container
      |                                                     |
      v                                                     v
 version atom + files                              /data on disk or S3FS
```

The data primitive is [`worotyns/atoms`](https://github.com/worotyns/atoms):
classes are the schema, JSON documents are the database, and the path layout is
prefix-friendly for object storage.

## Why it exists

- **Self-deployed internal APIs.** Small tools should not need a database
  cluster.
- **Inspectable output.** Every app is a readable `mod.ts` plus JSON documents.
- **Versioned by default.** v1 stays callable while v2 is built.
- **Agent-friendly.** Every RPC method becomes an MCP tool.
- **Portable data.** Put the app data on a normal disk, an S3FS mount, TigrisFS,
  or a replicated pair of disks.
- **Bounded scope.** No frontend builder, no arbitrary npm packages, no hidden
  SQL.

## Use cases

Good fit:

- internal calculators and CRUD tools,
- webhook/usage/billing helpers,
- carts, orders, wallets and ledgers,
- scheduled jobs and small queues,
- agent tools exposed over MCP,
- micro-SaaS where each atom is a small service.

Bad fit:

- analytics/BI and joins,
- high-concurrency OLTP,
- large datasets with complex queries,
- rich frontends,
- untrusted arbitrary code without a real sandbox,
- exactly-once distributed transactions.

## Requirements

To run an app locally you need:

- **OpenRouter account and API key** — create one at
  [openrouter.ai/keys](https://openrouter.ai/keys). The runtime refuses to start
  without `OPENROUTER_API_KEY`.
- **Deno 2.x** — <https://deno.com/>.
- **Podman 5+** or **Docker** — generated apps run in containers.
- **Task** (go-task) and **jq** for the examples below. `curl` works too.

On macOS with Podman:

```sh
brew install go-task jq
podman machine start
```

## Quick start

```sh
cp .env.example .env
# OPENROUTER_API_KEY=sk-or-...
# ATOMS_RUNTIME_TOKEN=change-me
deno task dev
```

The default model is `deepseek/deepseek-v4.1-flash`; override it with
`LLM_MODEL` in `.env`.

In another terminal, generate a real little shop:

```sh
task create NAME=shop PROMPT="E-commerce cart and orders for a tiny shop.
  Products have sku, name, priceCents and stock. One cart per owner with
  add/remove. checkout validates stock, decrements it, creates a pending order
  and clears the cart. Methods: createProduct, listProducts, getProduct,
  addToCart, removeFromCart, getCart, checkout, payOrder, cancelOrder,
  listOrders, getOrder. No UI."

task wait APP=shop VERSION=1
```

Use it:

```sh
task call APP=shop METHOD=createProduct \
  ARGS='{"sku":"keyboard","name":"Keyboard","priceCents":25000,"stock":5}'

task call APP=shop METHOD=addToCart \
  ARGS='{"owner":"mati","sku":"keyboard","quantity":2}'

task call APP=shop METHOD=checkout ARGS='{"owner":"mati"}'
```

You get a normal order back:

```json
{
  "totalCents": 50000,
  "status": "pending",
  "items": [{ "sku": "keyboard", "quantity": 2 }]
}
```

`create` and `iterate` are asynchronous. They return `status: "queued"`; poll
with `task wait`. A version becomes usable only after `ready`, `deployed` and
`active` are true.

## Showcase

| Tutorial                                       | What it demonstrates                                                      |
| ---------------------------------------------- | ------------------------------------------------------------------------- |
| [Billing API](./tutorials/billing-api/)        | raw usage events, `15m/1h/1d/1w/1m/1y` buckets, pagination, cost per unit |
| [Wallet](./tutorials/wallet/)                  | balances, append-only ledger, deposits, withdrawals, transfers            |
| [E-commerce cart](./tutorials/ecommerce-cart/) | products, carts, checkout, orders, stock validation                       |
| [Real-use-case test](./real-use-case-test/)    | 200 writes, history, v2 pricing, download/debug bundle                    |

Billing v2 result:

```json
{
  "totalUsage": 990,
  "totalCostPln": 0.099,
  "unitPricePln": 0.0001,
  "events": 200
}
```

All generated sources are in [`tutorials/`](./tutorials/), with prompts and curl
examples.

## Full flow: use -> iterate -> fork -> promote

This is the workflow the runtime is built for. You already have `shop` v1 from
the quick start. Iterate the running app:

```sh
task iterate APP=shop PROMPT="Add discount codes: a code gives a percentage
  off the cart. Keep all existing methods and data."

task wait APP=shop VERSION=2
task call APP=shop METHOD=applyDiscount \
  ARGS='{"owner":"mati","code":"WELCOME10"}'
```

Now test the next idea on production-like data, without touching production:

```sh
task fork APP=shop NAME=shop-v3 FROM=2 DATA=copy

task iterate APP=shop-v3 PROMPT="Add stock reservations with a 15 minute TTL.
  Keep existing methods."
task wait APP=shop-v3 VERSION=3
```

Promote only the code. Main data stays main data:

```sh
task promote APP=shop FORK=shop-v3
task wait APP=shop VERSION=3
task switch APP=shop VERSION=3
```

The old version remains callable and rollbackable. The fork keeps its test data
and lineage; production never sees it unless you explicitly copy it.

## Services talking

A generated app can call another generated app with `callService` from
`atoms/service`:

```ts
import { callService } from 'atoms/service';

const session = await callService('auth-service3', 'validate', { token });
```

The container never gets the admin token. It gets a service token that can only
invoke app methods, plus `ATOMS_RUNTIME_URL` pointing at the control plane. The
control plane checks the token and proxies the call.

The demo in [`demo/`](./demo/) is three separate services:

```text
users-service2      users, password hashes, roles
auth-service3       login, logout, multi-session validation
resources-service   authenticated, role-aware resource listing
```

```text
auth-service3     -> users-service2.verifyCredentials / getUser
resources-service -> auth-service3.validate
browser           -> runtime /rpc -> apps
```

Open <http://127.0.0.1:8787/demo> after starting the runtime. The page is plain
HTML + JS; it asks for the control-plane token, then drives login, sessions,
users and resources.

To allow app-to-app calls from Podman, the control plane must listen on
`0.0.0.0` (the example `.env` does this). The service token is separate from the
admin token and only permits `runtime.invoke`.

## What the generated app looks like

The LLM writes a normal atoms service, not a prompt-driven runtime:

```ts
import { Atom, createFs } from 'atoms';
import { createHttpHandler, defineService } from 'atoms/app';

const store = createFs('/data');

class Product extends Atom {
  sku = '';
  name = '';
  priceCents = 0;
  stock = 0;
}

const products = store.collection(Product);

const service = defineService({
  name: 'app',
  description: 'Cart and orders',
  methods: {
    createProduct: {
      description: 'Create a product',
      schema: { type: 'object' /* ... */ },
      input: (value) => value as { sku: string; name: string },
      handle: async (_ctx, input) => {
        const product = Object.assign(new Product(), input);
        return await products.save(product);
      },
    },
  },
});

Deno.serve(
  { port: 8000, hostname: '0.0.0.0' },
  createHttpHandler({ services: [service] }),
);
```

The runtime adds the boring parts: pinned dependencies, Dockerfile, typecheck,
image build, health check, version atoms, queue, logs and download bundle.

## Versions, forks, promotion

Normal versions share the app’s data:

```text
v1 writes -> deploy v2 -> v2 reads the same /data
```

A fork is an isolated sandbox app with explicit data policy:

```sh
# copy current data into a sandbox
task fork APP=shop NAME=shop-v3 FROM=2 DATA=copy

# test the fork like any other app
task iterate APP=shop-v3 PROMPT="..."
task wait APP=shop-v3 VERSION=3

# promote code only; production data stays production data
task promote APP=shop FORK=shop-v3
task wait APP=shop VERSION=3

# switch active version explicitly
task switch APP=shop VERSION=3
```

`DATA` can be `copy`, `empty` or `none`. `promote` copies the fork’s code into
the main app as the next version, then builds and deploys it. It does **not**
copy fork data back. Data from a sandbox is test data.

## Data on S3FS / TigrisFS / replicated disks

The generated app always uses `createFs('/data')`. The runtime decides what
`/data` is:

```text
data/apps/<app>/data          local disk
/mnt/bucket/apps/<app>/data   S3FS / TigrisFS mount
mirror(mount(fs, '/a'), mount(fs, '/b'))   app-level replication
```

`atoms` has an `fs` driver, `mirror()` and `mount()`; S3FS sees the same JSON
path layout. For production, use object-store versioning/snapshots as well.

## HTTP API

The control plane is a normal HTTP server:

```text
GET  /health
GET  /
POST /rpc
POST /mcp
GET  /apps/:app/download
```

Methods:

```text
create     iterate    list      get       versions   version
call       deploy     switch    rollback  promote    fork
logs       stop       usage
```

`task rpc METHOD=... ARGS='...'` is the escape hatch.

## Download a debug bundle

```sh
task download APP=billing-api
task download APP=billing-api OUT=/tmp/billing.zip
```

The zip contains:

```text
app.json
versions.json
deployments.json
versions/v1/... source + version metadata
versions/v2/...
app-data/       the app's /data volume
README.txt
```

## Safety model

Generated code is constrained, not trusted:

- imports: only `atoms`, `atoms/app`, `atoms/stream`,
- no `fetch`, `eval`, `Function`, `Deno.Command`, direct host FS APIs,
- `deno check` before building,
- container permissions: only port 8000 and `/data`, no `--allow-run`, no
  `--allow-env`, `--cached-only`,
- Podman limits: memory/CPU caps, no-new-privileges, all capabilities dropped,
- generated app has no UI and no auth; the control plane owns access.

The validator is a guardrail, not a proof. Treat generated apps as code review
candidates, especially before exposing them publicly.

## Benchmarks

Atoms primitives (M1, local SSD):

```text
memory: persist one atom          ~4.5 µs
memory: restore one atom          ~11 µs
memory: list 101 atoms            ~1.1 ms
disk: persist one atom            ~11 ms     (fsync)
disk: persist one atom (no fsync) ~0.6 ms
disk: restore one atom            ~49 µs
cache: restore one atom (hit)     ~11.5 µs
disk: list 101 atoms              ~5.2 ms
```

The runtime benchmark is intentionally small and lives in [`bench/`](./bench/).
The disk numbers are why the runtime keeps generated apps on their own volumes
and why S3FS/TigrisFS users should enable caching and object-store snapshots.

## Repository layout

```text
mod.ts                 control plane
src/generator/         prompt, validator, LLM client, templates
src/runtime/           Podman/Docker adapter
src/services/runtime.ts app/version/fork/deploy logic
tutorials/             generated example apps + prompts
real-use-case-test/    end-to-end HTTP test scripts
site/                  landing page
bench/                 runtime micro-benchmarks
```

## More docs

- [`architecture.md`](./architecture.md) — components, data layout, lifecycle.
- [`usage.md`](./usage.md) — commands, API, statuses, forks, debugging.
- [`tutorials/`](./tutorials/) — billing, wallet, e-commerce.
- [`site/index.html`](./site/index.html) — landing page.

## License

MIT
