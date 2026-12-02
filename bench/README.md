# Benchmarks

## Runtime micro-benchmarks

```sh
deno task bench
```

M1, Deno 2.9.6:

```text
validator: atoms-only mod.ts          ~2.3 µs
parser: LLM JSON with README fences   ~1.2 µs
rpc: dispatch one method              ~163 ns
```

These are the hot paths in the control plane. The expensive parts are LLM
latency, `deno check`, image build and container health, not JSON/RPC.

## Atoms storage benchmarks

The storage primitives live in
[worotyns/atoms](https://github.com/worotyns/atoms#benchmarks).

Local M1, local SSD:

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

For S3FS/TigrisFS, measure `get`/`list` latency and enable a local cache. The
runtime’s job is to keep generated apps simple; it does not make object storage
local.
