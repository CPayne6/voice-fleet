# Packed SDK TypeScript consumer check

From the repository root, after `pnpm install --frozen-lockfile`, run:

```sh
node infra/agent-sdk-check/typescript.cjs
```

The opt-in check uses the local npm CLI and workspace TypeScript compiler. It
packs the SDK, installs the tarball offline into a temporary package, compiles
strict TypeScript in both CommonJS and ESM modes, and executes the resulting
consumers with synthetic responses. It verifies typed enrollment, read-only
and follow-up providers and results, read-grant denial, and cancellation
signal propagation. The temporary package and its local npm cache are removed
when the check finishes. It uses no registry, real credentials, provider, or
running Fleet service.

`FLEET_SDK_CHECK_PACKAGE` can optionally point at another local SDK package
source for pre-merge verification. Only test trusted code: packing and running
the package executes that package's JavaScript.
