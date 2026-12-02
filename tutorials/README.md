# Tutorials

These are generated apps, kept as runnable examples of what atoms-runtime
produces.

| Tutorial                             | What it shows                                        | Source                              |
| ------------------------------------ | ---------------------------------------------------- | ----------------------------------- |
| [Billing API](./billing-api/)        | raw events, 6 aggregation windows, pagination, costs | [`mod.ts`](./billing-api/mod.ts)    |
| [Wallet](./wallet/)                  | mutable balances + append-only ledger, transfers     | [`mod.ts`](./wallet/mod.ts)         |
| [E-commerce cart](./ecommerce-cart/) | products, carts, checkout, orders                    | [`mod.ts`](./ecommerce-cart/mod.ts) |

Each tutorial contains its prompt, a readable `mod.ts`, and curl examples for
`task call`.

## Generating your own

Run the control plane, then:

```sh
task create NAME=my-app PROMPT="A small internal API that ..."
task wait APP=my-app VERSION=1
task call APP=my-app METHOD=someMethod ARGS='{}'
```

Iterate:

```sh
task iterate APP=my-app PROMPT="Add ... while keeping existing methods"
task wait APP=my-app VERSION=2
task switch APP=my-app VERSION=2
```

Fork for experiments:

```sh
task fork APP=my-app NAME=my-app-v2 FROM=1 DATA=copy
task promote APP=my-app FORK=my-app-v2
task wait APP=my-app VERSION=2
```
