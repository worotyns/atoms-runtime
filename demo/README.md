# Three-service demo

Open <http://127.0.0.1:8787/demo> while the control plane is running.

The page is a plain HTML + JS client. It talks to three separate apps:

```text
users-service2      users, password hashes, roles
auth-service3       sessions, login/logout, multi-session
resources-service   authenticated resources, role-aware listing
```

Service calls:

```text
auth-service3  --callService-->  users-service2.verifyCredentials / getUser
resources-service --callService--> auth-service3.validate
browser        --runtime /rpc--> apps
```

## Seed a user

```sh
task call APP=users-service2 METHOD=createUser \
  ARGS='{"username":"alice","password":"secret1","roles":["admin"]}'
```

Then on `/demo`:

1. paste `ATOMS_RUNTIME_TOKEN` into the runtime token field,
2. login as `alice` / `secret1`,
3. create a user, open sessions, create/list resources.

## Why `HOSTNAME=0.0.0.0`?

Containers reach the host control plane through `host.containers.internal`. The
control plane must listen on an interface the Podman VM can reach. The service
token only allows `runtime.invoke`; admin operations still require the main
runtime token.

For a public deployment, put the control plane behind auth/TLS and do not expose
port 8787 directly.

## Automated check

```sh
./demo/test.sh
```

It creates a user, logs in twice, lists sessions, creates and lists a resource,
logs out, and confirms the session is invalid afterward.
